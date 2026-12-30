package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.L10n;
import com.enterprise.matrix.config.MatrixException;
import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixProperties;
import com.enterprise.matrix.config.MatrixUiaaException;
import org.springframework.context.i18n.LocaleContextHolder;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.*;

/**
 * Implements Matrix E2EE key distribution endpoints with Ed25519 signature verification:
 * - /keys/upload (device keys with self-signature check, OTKs, fallback keys)
 * - /keys/query (device keys + cross-signing keys)
 * - /keys/claim (atomic FOR UPDATE SKIP LOCKED OTK claim with locked fallback support)
 * - /keys/changes (peer-scoped device list delta)
 * - /keys/device_signing/upload (Ed25519 trust chain check + UIAA on master key replacement)
 * - /keys/signatures/upload (caller identity & Ed25519 signature verification before merge)
 * - /sendToDevice/{eventType}/{txnId} (single-tx atomic idempotency + /sync wakeup)
 */
@Service
public class KeyService {

    private final JdbcTemplate jdbc;
    private final JsonMapper jsonMapper;
    private final SyncNotifier syncNotifier;
    private final AuthService authService;
    private final MatrixCryptoUtil cryptoUtil;
    private final ClusterSupport cluster;
    private final AuditService auditService;
    private final L10n l10n;
    private final int keyCountTtlSeconds;
    private final TransactionTemplate txTemplate;

    public KeyService(
            JdbcTemplate jdbc,
            JsonMapper jsonMapper,
            SyncNotifier syncNotifier,
            AuthService authService,
            MatrixCryptoUtil cryptoUtil,
            ClusterSupport cluster,
            AuditService auditService,
            L10n l10n,
            MatrixProperties props,
            PlatformTransactionManager transactionManager
    ) {
        this.jdbc = jdbc;
        this.jsonMapper = jsonMapper;
        this.syncNotifier = syncNotifier;
        this.authService = authService;
        this.cryptoUtil = cryptoUtil;
        this.cluster = cluster;
        this.auditService = auditService;
        this.l10n = l10n;
        this.keyCountTtlSeconds = props.cache().keyCountTtlSeconds();
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    @Transactional
    public Map<String, Object> uploadKeys(AuthContext ctx, JsonNode body) {
        String userId = ctx.userId();
        String deviceId = ctx.deviceId();
        long now = System.currentTimeMillis();

        // 1. Device keys with ownership & Ed25519 self-signature verification
        if (body.has("device_keys") && body.get("device_keys").isObject() && !body.get("device_keys").isEmpty()) {
            JsonNode dkNode = body.get("device_keys");
            validateDeviceKeys(userId, deviceId, dkNode);

            String dkJson = jsonMapper.writeValueAsString(dkNode);
            jdbc.update("""
                    INSERT INTO im_devices (user_id, device_id, device_keys_json, last_seen_ts, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (user_id, device_id) DO UPDATE
                    SET device_keys_json = EXCLUDED.device_keys_json, last_seen_ts = EXCLUDED.last_seen_ts
                    """, userId, deviceId, dkJson, now, now);

            recordDeviceListChange(userId);
        }

        // 2. One-time keys (batch upsert)
        if (body.has("one_time_keys") && body.get("one_time_keys").isObject()) {
            JsonNode otks = body.get("one_time_keys");
            List<Object[]> batch = new ArrayList<>();
            otks.properties().forEach(entry -> {
                String keyId = entry.getKey();
                int colonIdx = keyId.indexOf(':');
                String alg = colonIdx > 0 ? keyId.substring(0, colonIdx) : keyId;
                String keyJson = jsonMapper.writeValueAsString(entry.getValue());
                batch.add(new Object[]{userId, deviceId, alg, keyId, keyJson});
            });
            if (!batch.isEmpty()) {
                jdbc.batchUpdate("""
                        INSERT INTO im_one_time_keys (user_id, device_id, algorithm, key_id, key_json, claimed)
                        VALUES (?, ?, ?, ?, ?, FALSE)
                        ON CONFLICT (user_id, device_id, key_id) DO NOTHING
                        """, batch);
            }
        }

        // 3. Fallback keys
        JsonNode fallbacks = body.has("fallback_keys") ? body.get("fallback_keys")
                : body.get("org.matrix.msc2732.fallback_keys");
        if (fallbacks != null && fallbacks.isObject()) {
            fallbacks.properties().forEach(entry -> {
                String keyId = entry.getKey();
                int colonIdx = keyId.indexOf(':');
                String alg = colonIdx > 0 ? keyId.substring(0, colonIdx) : keyId;
                String keyJson = jsonMapper.writeValueAsString(entry.getValue());
                jdbc.update("""
                        INSERT INTO im_fallback_keys (user_id, device_id, algorithm, key_id, key_json, used)
                        VALUES (?, ?, ?, ?, ?, FALSE)
                        ON CONFLICT (user_id, device_id, algorithm) DO UPDATE
                        SET key_id = EXCLUDED.key_id, key_json = EXCLUDED.key_json, used = FALSE
                        """, userId, deviceId, alg, keyId, keyJson);
            });
        }

        evictDeviceKeyCountsAfterCommit(userId, deviceId);
        return Map.of("one_time_key_counts", queryOneTimeKeyCountsFromDb(userId, deviceId));
    }

    private void validateDeviceKeys(String userId, String deviceId, JsonNode dkNode) {
        if (!userId.equals(dkNode.path("user_id").asString(""))) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "device_keys.user_id does not match authenticated user");
        }
        if (!deviceId.equals(dkNode.path("device_id").asString(""))) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "device_keys.device_id does not match authenticated device");
        }
        String edKeyId = "ed25519:" + deviceId;
        String edPub = dkNode.path("keys").path(edKeyId).asString("");
        if (edPub.isBlank() || !cryptoUtil.isValidEd25519PublicKey(edPub)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Missing or invalid Ed25519 key in device_keys");
        }
        if (!cryptoUtil.verifyJsonSignature(dkNode, userId, edKeyId, edPub)) {
            throw MatrixException.badRequest("M_INVALID_SIGNATURE", "Invalid Ed25519 self-signature on device_keys");
        }
    }

    public DeviceKeyCounts getDeviceKeyCounts(String userId, String deviceId) {
        String cacheKey = userId + "|" + deviceId;
        String cached = cluster.getString(HazelcastConfig.MAP_KEY_COUNTS, cacheKey);
        if (cached != null) {
            try {
                JsonNode node = jsonMapper.readTree(cached);
                Map<String, Integer> otks = new LinkedHashMap<>();
                JsonNode otkNode = node.path("otk");
                if (otkNode.isObject()) {
                    otkNode.properties().forEach(e -> otks.put(e.getKey(), e.getValue().asInt(0)));
                }
                List<String> fb = new ArrayList<>();
                JsonNode fbNode = node.path("fb");
                if (fbNode.isArray()) {
                    for (JsonNode n : fbNode) fb.add(n.asString(""));
                }
                return new DeviceKeyCounts(otks, fb);
            } catch (Exception ignored) {
            }
        }
        Map<String, Integer> otks = queryOneTimeKeyCountsFromDb(userId, deviceId);
        List<String> fb = queryUnusedFallbackKeyTypesFromDb(userId, deviceId);
        try {
            cluster.putString(
                    HazelcastConfig.MAP_KEY_COUNTS,
                    cacheKey,
                    jsonMapper.writeValueAsString(Map.of("otk", otks, "fb", fb)),
                    keyCountTtlSeconds
            );
        } catch (Exception ignored) {
        }
        return new DeviceKeyCounts(otks, fb);
    }

    public Map<String, Integer> getOneTimeKeyCounts(String userId, String deviceId) {
        return getDeviceKeyCounts(userId, deviceId).oneTimeKeyCounts();
    }

    public List<String> getUnusedFallbackKeyTypes(String userId, String deviceId) {
        return getDeviceKeyCounts(userId, deviceId).unusedFallbackKeyTypes();
    }

    private void evictDeviceKeyCountsAfterCommit(String userId, String deviceId) {
        String cacheKey = userId + "|" + deviceId;
        cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey);
        syncNotifier.afterCommit(() -> cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey));
    }

    private Map<String, Integer> queryOneTimeKeyCountsFromDb(String userId, String deviceId) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        jdbc.query("""
                SELECT algorithm, COUNT(*) AS cnt
                FROM im_one_time_keys
                WHERE user_id = ? AND device_id = ? AND claimed = FALSE
                GROUP BY algorithm
                """,
                rs -> {
                    counts.put(rs.getString("algorithm"), rs.getInt("cnt"));
                },
                userId, deviceId
        );
        return counts;
    }

    private List<String> queryUnusedFallbackKeyTypesFromDb(String userId, String deviceId) {
        return jdbc.query(
                "SELECT algorithm FROM im_fallback_keys WHERE user_id = ? AND device_id = ? AND used = FALSE",
                (rs, rn) -> rs.getString("algorithm"),
                userId, deviceId
        );
    }

    public record DeviceKeyCounts(Map<String, Integer> oneTimeKeyCounts, List<String> unusedFallbackKeyTypes) {}

    public Map<String, Object> queryKeys(JsonNode body) {
        Map<String, Map<String, JsonNode>> deviceKeysResult = new LinkedHashMap<>();
        Map<String, JsonNode> masterKeys = new LinkedHashMap<>();
        Map<String, JsonNode> selfSigningKeys = new LinkedHashMap<>();
        Map<String, JsonNode> userSigningKeys = new LinkedHashMap<>();

        JsonNode reqDeviceKeys = body.path("device_keys");
        if (reqDeviceKeys.isObject()) {
            reqDeviceKeys.properties().forEach(entry -> {
                String userId = entry.getKey();
                Set<String> requestedDevices = new HashSet<>();
                if (entry.getValue().isArray()) {
                    for (JsonNode d : entry.getValue()) {
                        requestedDevices.add(d.asString());
                    }
                }

                Map<String, JsonNode> userDevMap = new LinkedHashMap<>();
                jdbc.query("""
                        SELECT device_id, display_name, device_keys_json
                        FROM im_devices
                        WHERE user_id = ? AND device_keys_json IS NOT NULL
                        """,
                        rs -> {
                            String devId = rs.getString("device_id");
                            if (!requestedDevices.isEmpty() && !requestedDevices.contains(devId)) {
                                return;
                            }
                            ObjectNode dkNode = (ObjectNode) jsonMapper.readTree(rs.getString("device_keys_json"));
                            String disp = rs.getString("display_name");
                            if (disp != null && !dkNode.has("unsigned")) {
                                ObjectNode unsigned = jsonMapper.createObjectNode();
                                unsigned.put("device_display_name", disp);
                                dkNode.set("unsigned", unsigned);
                            }
                            userDevMap.put(devId, dkNode);
                        },
                        userId
                );
                deviceKeysResult.put(userId, userDevMap);

                // Cross-signing keys if present
                jdbc.query("SELECT key_type, key_json FROM im_cross_signing_keys WHERE user_id = ?",
                        rs -> {
                            String kt = rs.getString("key_type");
                            JsonNode kn = jsonMapper.readTree(rs.getString("key_json"));
                            switch (kt) {
                                case "master" -> masterKeys.put(userId, kn);
                                case "self_signing" -> selfSigningKeys.put(userId, kn);
                                case "user_signing" -> userSigningKeys.put(userId, kn);
                            }
                        },
                        userId
                );
            });
        }

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("device_keys", deviceKeysResult);
        resp.put("failures", Map.of());
        if (!masterKeys.isEmpty()) resp.put("master_keys", masterKeys);
        if (!selfSigningKeys.isEmpty()) resp.put("self_signing_keys", selfSigningKeys);
        if (!userSigningKeys.isEmpty()) resp.put("user_signing_keys", userSigningKeys);
        return resp;
    }

    @Transactional
    public Map<String, Object> claimKeys(JsonNode body) {
        Map<String, Map<String, Map<String, JsonNode>>> result = new LinkedHashMap<>();
        JsonNode reqOtks = body.path("one_time_keys");

        if (reqOtks.isObject()) {
            // Sort userIds and deviceIds deterministically so concurrent FOR UPDATE locks never deadlock
            List<Map.Entry<String, JsonNode>> sortedUsers = new ArrayList<>();
            reqOtks.properties().forEach(sortedUsers::add);
            sortedUsers.sort(Map.Entry.comparingByKey());

            for (Map.Entry<String, JsonNode> userEntry : sortedUsers) {
                String userId = userEntry.getKey();
                JsonNode devMap = userEntry.getValue();
                if (!devMap.isObject()) continue;

                List<Map.Entry<String, JsonNode>> sortedDevices = new ArrayList<>();
                devMap.properties().forEach(sortedDevices::add);
                sortedDevices.sort(Map.Entry.comparingByKey());

                Map<String, Map<String, JsonNode>> claimedForUser = new LinkedHashMap<>();
                for (Map.Entry<String, JsonNode> devEntry : sortedDevices) {
                    String deviceId = devEntry.getKey();
                    String algorithm = devEntry.getValue().asString();

                    // Atomic claim with FOR UPDATE SKIP LOCKED
                    List<Map<String, Object>> rows = jdbc.queryForList("""
                            SELECT id, key_id, key_json
                            FROM im_one_time_keys
                            WHERE user_id = ? AND device_id = ? AND algorithm = ? AND claimed = FALSE
                            ORDER BY id ASC
                            LIMIT 1
                            FOR UPDATE SKIP LOCKED
                            """, userId, deviceId, algorithm);

                    if (!rows.isEmpty()) {
                        Map<String, Object> row = rows.getFirst();
                        Long id = ((Number) row.get("id")).longValue();
                        jdbc.update("UPDATE im_one_time_keys SET claimed = TRUE, claimed_at = ? WHERE id = ?",
                                System.currentTimeMillis(), id);
                        evictDeviceKeyCountsAfterCommit(userId, deviceId);
                        claimedForUser.put(deviceId, Map.of(
                                (String) row.get("key_id"),
                                jsonMapper.readTree((String) row.get("key_json"))
                        ));
                    } else {
                        // Fall back to fallback key if OTKs are exhausted
                        List<Map<String, Object>> fbRows = jdbc.queryForList("""
                                SELECT key_id, key_json
                                FROM im_fallback_keys
                                WHERE user_id = ? AND device_id = ? AND algorithm = ?
                                FOR UPDATE
                                """, userId, deviceId, algorithm);
                        if (!fbRows.isEmpty()) {
                            Map<String, Object> fb = fbRows.getFirst();
                            jdbc.update("""
                                    UPDATE im_fallback_keys SET used = TRUE
                                    WHERE user_id = ? AND device_id = ? AND algorithm = ?
                                    """, userId, deviceId, algorithm);
                            evictDeviceKeyCountsAfterCommit(userId, deviceId);
                            claimedForUser.put(deviceId, Map.of(
                                    (String) fb.get("key_id"),
                                    jsonMapper.readTree((String) fb.get("key_json"))
                            ));
                        }
                    }
                }

                if (!claimedForUser.isEmpty()) {
                    result.put(userId, claimedForUser);
                }
            }
        }

        return Map.of("one_time_keys", result, "failures", Map.of());
    }

    /**
     * Uploads user cross-signing keys with strict Ed25519 trust-chain verification:
     * 1. Validates user_id, usage, and Ed25519 public key format on every uploaded key.
     * 2. Verifies self_signing_key and user_signing_key carry valid Ed25519 signatures from master_key.
     * 3. Requires UIAA (m.login.password) when replacing an existing master_key with a different key.
     */
    @Transactional
    public void uploadCrossSigningKeys(AuthContext ctx, JsonNode body) {
        String userId = ctx.userId();
        JsonNode masterKey = body.get("master_key");
        JsonNode selfSigningKey = body.get("self_signing_key");
        JsonNode userSigningKey = body.get("user_signing_key");

        Ed25519KeyEntry incomingMaster = null;
        if (masterKey != null && masterKey.isObject()) {
            incomingMaster = validateCrossSigningKeyStructure(userId, "master", masterKey);
        }

        // Load existing master key from DB if present
        Ed25519KeyEntry existingMaster = loadExistingMasterKey(userId);

        // Require UIAA password confirmation when replacing an existing master_key with a different key
        if (incomingMaster != null && existingMaster != null
                && !incomingMaster.pubKey().equals(existingMaster.pubKey())) {
            requireUiaaPassword(ctx, body.get("auth"));
        }

        Ed25519KeyEntry effectiveMaster = incomingMaster != null ? incomingMaster : existingMaster;

        // If master_key carries signatures from user's own uploading device or itself, verify them
        if (masterKey != null && masterKey.isObject()) {
            verifyOptionalSelfOrDeviceSignatures(ctx, masterKey, incomingMaster);
        }

        if (selfSigningKey != null && selfSigningKey.isObject()) {
            validateCrossSigningKeyStructure(userId, "self_signing", selfSigningKey);
            if (effectiveMaster == null) {
                throw MatrixException.badRequest("M_MISSING_PARAM", "Cannot upload self_signing_key without a master_key");
            }
            if (!cryptoUtil.verifyJsonSignature(selfSigningKey, userId, effectiveMaster.keyId(), effectiveMaster.pubKey())) {
                throw MatrixException.badRequest("M_INVALID_SIGNATURE", "self_signing_key must carry a valid Ed25519 signature from master_key");
            }
        }

        if (userSigningKey != null && userSigningKey.isObject()) {
            validateCrossSigningKeyStructure(userId, "user_signing", userSigningKey);
            if (effectiveMaster == null) {
                throw MatrixException.badRequest("M_MISSING_PARAM", "Cannot upload user_signing_key without a master_key");
            }
            if (!cryptoUtil.verifyJsonSignature(userSigningKey, userId, effectiveMaster.keyId(), effectiveMaster.pubKey())) {
                throw MatrixException.badRequest("M_INVALID_SIGNATURE", "user_signing_key must carry a valid Ed25519 signature from master_key");
            }
        }

        upsertCrossSigning(userId, "master", masterKey);
        upsertCrossSigning(userId, "self_signing", selfSigningKey);
        upsertCrossSigning(userId, "user_signing", userSigningKey);
        recordDeviceListChange(userId);
        auditService.record(userId, ctx.deviceId(), "CROSS_SIGNING_UPLOAD", "USER", userId, "SUCCESS",
                Map.of("replaced_master", incomingMaster != null && existingMaster != null
                        && !incomingMaster.pubKey().equals(existingMaster.pubKey())));
    }

    private void requireUiaaPassword(AuthContext ctx, JsonNode authNode) {
        String sessionId = (authNode != null && authNode.has("session") && !authNode.path("session").asString("").isBlank())
                ? authNode.path("session").asString()
                : UUID.randomUUID().toString();
        if (authNode == null || !authNode.isObject() || !"m.login.password".equals(authNode.path("type").asString(""))) {
            throw MatrixUiaaException.passwordChallenge(sessionId, null);
        }
        String password = authNode.path("password").asString("");
        if (!authService.verifyUserPassword(ctx.userId(), password)) {
            throw MatrixUiaaException.passwordChallenge(sessionId, "Invalid password");
        }
    }

    private Ed25519KeyEntry validateCrossSigningKeyStructure(String userId, String expectedUsage, JsonNode keyNode) {
        if (!userId.equals(keyNode.path("user_id").asString(""))) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "{0} key user_id mismatch", expectedUsage);
        }
        boolean hasUsage = false;
        JsonNode usageNode = keyNode.path("usage");
        if (usageNode.isArray()) {
            for (JsonNode u : usageNode) {
                if (expectedUsage.equals(u.asString(""))) {
                    hasUsage = true;
                    break;
                }
            }
        }
        if (!hasUsage) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Missing expected usage '{0}' in cross-signing key", expectedUsage);
        }
        Ed25519KeyEntry entry = extractEd25519Key(keyNode);
        if (entry == null || !cryptoUtil.isValidEd25519PublicKey(entry.pubKey())) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Missing or invalid Ed25519 public key in {0} key", expectedUsage);
        }
        return entry;
    }

    private Ed25519KeyEntry loadExistingMasterKey(String userId) {
        List<String> rows = jdbc.query(
                "SELECT key_json FROM im_cross_signing_keys WHERE user_id = ? AND key_type = 'master'",
                (rs, rn) -> rs.getString("key_json"),
                userId
        );
        if (rows.isEmpty() || rows.getFirst() == null) {
            return null;
        }
        return extractEd25519Key(jsonMapper.readTree(rows.getFirst()));
    }

    private void verifyOptionalSelfOrDeviceSignatures(AuthContext ctx, JsonNode masterKey, Ed25519KeyEntry incomingMaster) {
        JsonNode userSigs = masterKey.path("signatures").path(ctx.userId());
        if (!userSigs.isObject()) return;

        Map<String, String> knownKeys = loadUserEd25519PublicKeys(ctx.userId());
        if (incomingMaster != null) {
            knownKeys.put(incomingMaster.keyId(), incomingMaster.pubKey());
        }
        userSigs.properties().forEach(sigEntry -> {
            String keyId = sigEntry.getKey();
            String knownPub = knownKeys.get(keyId);
            if (knownPub != null) {
                if (!cryptoUtil.verifyJsonSignature(masterKey, ctx.userId(), keyId, knownPub)) {
                    throw MatrixException.badRequest("M_INVALID_SIGNATURE", "Invalid Ed25519 signature on master_key for {0}", keyId);
                }
            }
        });
    }

    private Ed25519KeyEntry extractEd25519Key(JsonNode keyObj) {
        JsonNode keysNode = keyObj.path("keys");
        if (!keysNode.isObject()) return null;
        for (var entry : keysNode.properties()) {
            if (entry.getKey().startsWith("ed25519:")) {
                String pub = entry.getValue().asString("");
                if (!pub.isBlank()) {
                    return new Ed25519KeyEntry(entry.getKey(), pub);
                }
            }
        }
        return null;
    }

    private void upsertCrossSigning(String userId, String type, JsonNode keyNode) {
        if (keyNode == null || !keyNode.isObject()) return;
        jdbc.update("""
                INSERT INTO im_cross_signing_keys (user_id, key_type, key_json)
                VALUES (?, ?, ?)
                ON CONFLICT (user_id, key_type) DO UPDATE SET key_json = EXCLUDED.key_json
                """, userId, type, jsonMapper.writeValueAsString(keyNode));
    }

    /**
     * Verifies and merges incoming Ed25519 signatures into stored device_keys or cross-signing keys.
     * Only signatures authored by ctx.userId() and cryptographically verified against ctx.userId()'s
     * stored Ed25519 keys (device or cross-signing) are accepted; invalid entries are reported in failures.
     */
    @Transactional
    public Map<String, Object> uploadSignatures(AuthContext ctx, JsonNode body) {
        Map<String, Map<String, Map<String, Object>>> failures = new LinkedHashMap<>();
        String callerUserId = ctx.userId();
        Map<String, String> callerEd25519Keys = loadUserEd25519PublicKeys(callerUserId);

        if (body.isObject()) {
            body.properties().forEach(userEntry -> {
                String targetUserId = userEntry.getKey();
                JsonNode keysObj = userEntry.getValue();
                if (!keysObj.isObject()) return;

                boolean userModified = false;
                for (var keyEntry : keysObj.properties()) {
                    String keyIdOrDeviceId = keyEntry.getKey();
                    JsonNode signedObj = keyEntry.getValue();
                    JsonNode newSigs = signedObj.get("signatures");
                    if (newSigs == null || !newSigs.isObject()) {
                        recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_BAD_JSON", "Missing signatures object");
                        continue;
                    }

                    // Locate stored target object (device key or cross-signing key)
                    ObjectNode storedTarget = null;
                    String matchedCrossSigningType = null;

                    List<String> existingDev = jdbc.query(
                            "SELECT device_keys_json FROM im_devices WHERE user_id = ? AND device_id = ?",
                            (rs, rn) -> rs.getString("device_keys_json"),
                            targetUserId, keyIdOrDeviceId
                    );
                    if (!existingDev.isEmpty() && existingDev.getFirst() != null) {
                        storedTarget = (ObjectNode) jsonMapper.readTree(existingDev.getFirst());
                    } else {
                        List<Map<String, Object>> csRows = jdbc.queryForList(
                                "SELECT key_type, key_json FROM im_cross_signing_keys WHERE user_id = ?",
                                targetUserId
                        );
                        for (Map<String, Object> csRow : csRows) {
                            String keyType = (String) csRow.get("key_type");
                            String keyJson = (String) csRow.get("key_json");
                            if (keyJson == null) continue;
                            ObjectNode csNode = (ObjectNode) jsonMapper.readTree(keyJson);
                            if (matchesCrossSigningKey(csNode, keyIdOrDeviceId)) {
                                storedTarget = csNode;
                                matchedCrossSigningType = keyType;
                                break;
                            }
                        }
                    }

                    if (storedTarget == null) {
                        recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_NOT_FOUND", "Target key not found");
                        continue;
                    }

                    // Validate that signatures are ONLY by callerUserId and cryptographically verify over storedTarget
                    ObjectNode verifiedSigsRoot = jsonMapper.createObjectNode();
                    ObjectNode verifiedCallerSigs = verifiedSigsRoot.putObject(callerUserId);
                    byte[] canonicalTarget = cryptoUtil.canonicalJsonBytes(storedTarget, true);
                    boolean failed = false;

                    for (var signerEntry : newSigs.properties()) {
                        String signerUser = signerEntry.getKey();
                        if (!callerUserId.equals(signerUser)) {
                            recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_FORBIDDEN",
                                    "Cannot upload signatures on behalf of another user: {0}", signerUser);
                            failed = true;
                            break;
                        }
                        JsonNode sigMap = signerEntry.getValue();
                        if (!sigMap.isObject()) {
                            recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_BAD_JSON", "Invalid signature map");
                            failed = true;
                            break;
                        }
                        for (var sig : sigMap.properties()) {
                            String signerKeyId = sig.getKey();
                            String sigB64 = sig.getValue().asString("");
                            String pubKey = callerEd25519Keys.get(signerKeyId);
                            if (pubKey == null) {
                                recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_INVALID_SIGNATURE",
                                        "Unknown signing key: {0}", signerKeyId);
                                failed = true;
                                break;
                            }
                            if (!cryptoUtil.verifyEd25519(pubKey, canonicalTarget, sigB64)) {
                                recordFailure(failures, targetUserId, keyIdOrDeviceId, "M_INVALID_SIGNATURE",
                                        "Ed25519 signature verification failed for {0}", signerKeyId);
                                failed = true;
                                break;
                            }
                            verifiedCallerSigs.put(signerKeyId, sigB64);
                        }
                        if (failed) break;
                    }

                    if (!failed && !verifiedCallerSigs.isEmpty()) {
                        mergeSignatures(storedTarget, verifiedSigsRoot);
                        if (matchedCrossSigningType == null) {
                            jdbc.update(
                                    "UPDATE im_devices SET device_keys_json = ? WHERE user_id = ? AND device_id = ?",
                                    jsonMapper.writeValueAsString(storedTarget), targetUserId, keyIdOrDeviceId
                            );
                        } else {
                            jdbc.update(
                                    "UPDATE im_cross_signing_keys SET key_json = ? WHERE user_id = ? AND key_type = ?",
                                    jsonMapper.writeValueAsString(storedTarget), targetUserId, matchedCrossSigningType
                            );
                        }
                        userModified = true;
                    }
                }
                if (userModified) {
                    recordDeviceListChange(targetUserId);
                }
            });
        }
        return Map.of("failures", failures);
    }

    private void recordFailure(
            Map<String, Map<String, Map<String, Object>>> failures,
            String userId, String keyId, String errcode, String error, Object... args
    ) {
        String localized = l10n.t(LocaleContextHolder.getLocale(), error, args);
        failures.computeIfAbsent(userId, k -> new LinkedHashMap<>())
                .put(keyId, Map.of("errcode", errcode, "error", localized));
    }

    private Map<String, String> loadUserEd25519PublicKeys(String userId) {
        Map<String, String> map = new LinkedHashMap<>();
        // 1. Device Ed25519 keys
        jdbc.query(
                "SELECT device_keys_json FROM im_devices WHERE user_id = ? AND device_keys_json IS NOT NULL",
                rs -> {
                    JsonNode dk = jsonMapper.readTree(rs.getString("device_keys_json"));
                    JsonNode keys = dk.path("keys");
                    if (keys.isObject()) {
                        keys.properties().forEach(e -> {
                            if (e.getKey().startsWith("ed25519:")) {
                                map.put(e.getKey(), e.getValue().asString(""));
                            }
                        });
                    }
                },
                userId
        );
        // 2. Cross-signing Ed25519 keys (master / self_signing / user_signing)
        jdbc.query(
                "SELECT key_json FROM im_cross_signing_keys WHERE user_id = ?",
                rs -> {
                    JsonNode cs = jsonMapper.readTree(rs.getString("key_json"));
                    JsonNode keys = cs.path("keys");
                    if (keys.isObject()) {
                        keys.properties().forEach(e -> {
                            if (e.getKey().startsWith("ed25519:")) {
                                map.put(e.getKey(), e.getValue().asString(""));
                            }
                        });
                    }
                },
                userId
        );
        return map;
    }

    private boolean matchesCrossSigningKey(ObjectNode csNode, String keyIdOrPubKey) {
        JsonNode keysNode = csNode.get("keys");
        if (keysNode == null || !keysNode.isObject()) return false;
        for (var entry : keysNode.properties()) {
            if (entry.getKey().equals(keyIdOrPubKey)
                    || entry.getKey().endsWith(":" + keyIdOrPubKey)
                    || entry.getValue().asString("").equals(keyIdOrPubKey)) {
                return true;
            }
        }
        return false;
    }

    private void mergeSignatures(ObjectNode target, JsonNode incomingSigs) {
        ObjectNode sigRoot = target.has("signatures") && target.get("signatures").isObject()
                ? (ObjectNode) target.get("signatures")
                : target.putObject("signatures");
        incomingSigs.properties().forEach(signerEntry -> {
            ObjectNode signerNode = sigRoot.has(signerEntry.getKey()) && sigRoot.get(signerEntry.getKey()).isObject()
                    ? (ObjectNode) sigRoot.get(signerEntry.getKey())
                    : sigRoot.putObject(signerEntry.getKey());
            signerEntry.getValue().properties().forEach(sig -> signerNode.set(sig.getKey(), sig.getValue()));
        });
    }

    public Map<String, Object> getKeyChanges(AuthContext ctx, long fromStream, long toStream) {
        String userId = ctx.userId();
        List<String> changed = jdbc.query("""
                SELECT DISTINCT dlc.user_id
                FROM im_device_list_changes dlc
                WHERE dlc.stream_id > ? AND dlc.stream_id <= ?
                  AND (
                    dlc.user_id = ?
                    OR EXISTS (
                      SELECT 1
                      FROM im_room_members rm1
                      JOIN im_room_members rm2 ON rm1.room_id = rm2.room_id
                      WHERE rm1.user_id = ? AND rm1.membership = 'join'
                        AND rm2.user_id = dlc.user_id AND rm2.membership IN ('join', 'invite')
                    )
                  )
                """,
                (rs, rn) -> rs.getString("user_id"),
                fromStream, toStream, userId, userId
        );
        return Map.of("changed", changed, "left", List.of());
    }

    public void sendToDevice(AuthContext ctx, String eventType, String txnId, JsonNode body) {
        JsonNode messages = body.path("messages");
        if (!messages.isObject()) return;

        // Merge txnId idempotency record and message batch insert into a single atomic transaction.
        // If message insert fails, txnId is rolled back together so client retries are never silently dropped.
        boolean hasTxnId = txnId != null && !txnId.isBlank();
        boolean[] txnInserted = {false};
        try {
            txTemplate.executeWithoutResult(status -> {
                if (hasTxnId) {
                    jdbc.update("""
                            INSERT INTO im_to_device_txns (user_id, device_id, event_type, txn_id, created_at)
                            VALUES (?, ?, ?, ?, ?)
                            """, ctx.userId(), ctx.deviceId(), eventType, txnId, System.currentTimeMillis());
                    txnInserted[0] = true;
                }
                doSendToDeviceInTx(ctx, eventType, messages);
            });
        } catch (DataIntegrityViolationException ex) {
            if (hasTxnId && !txnInserted[0]) {
                // Already processed this txnId; return idempotently
                return;
            }
            throw ex;
        }
    }

    private void doSendToDeviceInTx(AuthContext ctx, String eventType, JsonNode messages) {
        List<Object[]> batch = new ArrayList<>();
        Set<String> targetDeviceKeys = new HashSet<>();
        long now = System.currentTimeMillis();

        messages.properties().forEach(userEntry -> {
            String targetUserId = userEntry.getKey();
            JsonNode devMessages = userEntry.getValue();
            if (!devMessages.isObject()) return;

            devMessages.properties().forEach(devEntry -> {
                String targetDeviceId = devEntry.getKey();
                String contentJson = jsonMapper.writeValueAsString(devEntry.getValue());

                if ("*".equals(targetDeviceId)) {
                    List<String> allDevs = jdbc.query(
                            "SELECT device_id FROM im_devices WHERE user_id = ?",
                            (rs, rn) -> rs.getString("device_id"),
                            targetUserId
                    );
                    for (String d : allDevs) {
                        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
                        batch.add(new Object[]{streamId, targetUserId, d, ctx.userId(), eventType, contentJson, now});
                        targetDeviceKeys.add(targetUserId + "|" + d);
                    }
                } else {
                    Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
                    batch.add(new Object[]{streamId, targetUserId, targetDeviceId, ctx.userId(), eventType, contentJson, now});
                    targetDeviceKeys.add(targetUserId + "|" + targetDeviceId);
                }
            });
        });

        if (!batch.isEmpty()) {
            jdbc.batchUpdate("""
                    INSERT INTO im_to_device_messages
                        (stream_id, target_user_id, target_device_id, sender_user_id, event_type, content_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, batch);
            syncNotifier.notifyDevicesAfterCommit(targetDeviceKeys);
        }
    }

    public void recordDeviceListChange(String userId) {
        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        jdbc.update("INSERT INTO im_device_list_changes (stream_id, user_id, created_at) VALUES (?, ?, ?)", streamId, userId, System.currentTimeMillis());

        // Notify all users sharing a room with userId (plus userId themselves)
        List<String> peers = jdbc.query("""
                SELECT DISTINCT rm2.user_id
                FROM im_room_members rm1
                JOIN im_room_members rm2 ON rm1.room_id = rm2.room_id
                WHERE rm1.user_id = ? AND rm1.membership IN ('join', 'invite') AND rm2.membership = 'join'
                """, (rs, rn) -> rs.getString("user_id"), userId);
        Set<String> notifySet = new HashSet<>(peers);
        notifySet.add(userId);
        syncNotifier.notifyUsersAfterCommit(notifySet);
    }

    private record Ed25519KeyEntry(String keyId, String pubKey) {}
}
