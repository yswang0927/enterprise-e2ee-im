package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.*;

/**
 * Implements Matrix Client-Server v3 Server-Side Key Backup (/room_keys/*).
 * Stores client-encrypted Megolm session keys so users can recover chat history on new devices.
 */
@Service
public class RoomKeyBackupService {

    private final JdbcTemplate jdbc;
    private final JsonMapper jsonMapper;

    public RoomKeyBackupService(JdbcTemplate jdbc, JsonMapper jsonMapper) {
        this.jdbc = jdbc;
        this.jsonMapper = jsonMapper;
    }

    @Transactional
    public Map<String, Object> createVersion(AuthContext ctx, JsonNode body) {
        String algorithm = body.path("algorithm").asString("");
        JsonNode authData = body.path("auth_data");
        if (algorithm.isBlank() || !authData.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Missing algorithm or auth_data");
        }
        Long version = jdbc.queryForObject("""
                INSERT INTO im_room_key_backup_versions (user_id, algorithm, auth_data_json, etag, deleted, created_at)
                VALUES (?, ?, ?, 1, FALSE, ?)
                RETURNING version
                """,
                Long.class,
                ctx.userId(), algorithm, jsonMapper.writeValueAsString(authData), System.currentTimeMillis()
        );
        return Map.of("version", String.valueOf(version));
    }

    public Map<String, Object> getLatestVersion(AuthContext ctx) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT version, algorithm, auth_data_json, etag
                FROM im_room_key_backup_versions
                WHERE user_id = ? AND deleted = FALSE
                ORDER BY version DESC
                LIMIT 1
                """, ctx.userId());
        if (rows.isEmpty()) {
            throw MatrixException.notFound("No room key backup version found");
        }
        return formatVersionRow(ctx.userId(), rows.getFirst());
    }

    public Map<String, Object> getVersion(AuthContext ctx, String versionStr) {
        long version = parseVersion(versionStr);
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT version, algorithm, auth_data_json, etag
                FROM im_room_key_backup_versions
                WHERE user_id = ? AND version = ? AND deleted = FALSE
                """, ctx.userId(), version);
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Room key backup version not found: {0}", versionStr);
        }
        return formatVersionRow(ctx.userId(), rows.getFirst());
    }

    @Transactional
    public void updateVersion(AuthContext ctx, String versionStr, JsonNode body) {
        long version = parseVersion(versionStr);
        JsonNode authData = body.path("auth_data");
        if (!authData.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Missing auth_data");
        }
        int updated = jdbc.update("""
                UPDATE im_room_key_backup_versions
                SET auth_data_json = ?, etag = etag + 1
                WHERE user_id = ? AND version = ? AND deleted = FALSE
                """, jsonMapper.writeValueAsString(authData), ctx.userId(), version);
        if (updated == 0) {
            throw MatrixException.notFound("Room key backup version not found: {0}", versionStr);
        }
    }

    @Transactional
    public void deleteVersion(AuthContext ctx, String versionStr) {
        long version = parseVersion(versionStr);
        int updated = jdbc.update("""
                UPDATE im_room_key_backup_versions
                SET deleted = TRUE
                WHERE user_id = ? AND version = ? AND deleted = FALSE
                """, ctx.userId(), version);
        if (updated == 0) {
            throw MatrixException.notFound("Room key backup version not found: {0}", versionStr);
        }
        jdbc.update("DELETE FROM im_room_key_backups WHERE user_id = ? AND version = ?", ctx.userId(), version);
    }

    @Transactional
    public Map<String, Object> putAllKeys(AuthContext ctx, String versionStr, JsonNode body) {
        long version = ensureLatestVersion(ctx.userId(), versionStr);
        JsonNode rooms = body.path("rooms");
        if (rooms.isObject()) {
            rooms.properties().forEach(roomEntry -> {
                String roomId = roomEntry.getKey();
                JsonNode sessions = roomEntry.getValue().path("sessions");
                if (sessions.isObject()) {
                    sessions.properties().forEach(sessEntry ->
                            upsertSessionKey(ctx.userId(), version, roomId, sessEntry.getKey(), sessEntry.getValue())
                    );
                }
            });
        }
        return bumpEtagAndCount(ctx.userId(), version);
    }

    @Transactional
    public Map<String, Object> putRoomKeys(AuthContext ctx, String versionStr, String roomId, JsonNode body) {
        long version = ensureLatestVersion(ctx.userId(), versionStr);
        JsonNode sessions = body.path("sessions");
        if (sessions.isObject()) {
            sessions.properties().forEach(sessEntry ->
                    upsertSessionKey(ctx.userId(), version, roomId, sessEntry.getKey(), sessEntry.getValue())
            );
        }
        return bumpEtagAndCount(ctx.userId(), version);
    }

    @Transactional
    public Map<String, Object> putSessionKey(
            AuthContext ctx, String versionStr, String roomId, String sessionId, JsonNode body
    ) {
        long version = ensureLatestVersion(ctx.userId(), versionStr);
        upsertSessionKey(ctx.userId(), version, roomId, sessionId, body);
        return bumpEtagAndCount(ctx.userId(), version);
    }

    public Map<String, Object> getAllKeys(AuthContext ctx, String versionStr) {
        long version = ensureVersionExists(ctx.userId(), versionStr);
        Map<String, Map<String, Object>> roomsMap = new LinkedHashMap<>();

        jdbc.query("""
                SELECT room_id, session_id, first_message_index, forwarded_count, is_verified, session_data_json
                FROM im_room_key_backups
                WHERE user_id = ? AND version = ?
                """,
                rs -> {
                    String roomId = rs.getString("room_id");
                    String sessionId = rs.getString("session_id");
                    Map<String, Object> roomObj = roomsMap.computeIfAbsent(roomId, k -> {
                        Map<String, Object> m = new LinkedHashMap<>();
                        m.put("sessions", new LinkedHashMap<String, Object>());
                        return m;
                    });
                    @SuppressWarnings("unchecked")
                    Map<String, Object> sessions = (Map<String, Object>) roomObj.get("sessions");
                    sessions.put(sessionId, formatSessionRow(
                            rs.getInt("first_message_index"),
                            rs.getInt("forwarded_count"),
                            rs.getBoolean("is_verified"),
                            rs.getString("session_data_json")
                    ));
                },
                ctx.userId(), version
        );
        return Map.of("rooms", roomsMap);
    }

    public Map<String, Object> getRoomKeys(AuthContext ctx, String versionStr, String roomId) {
        long version = ensureVersionExists(ctx.userId(), versionStr);
        Map<String, Object> sessions = new LinkedHashMap<>();
        jdbc.query("""
                SELECT session_id, first_message_index, forwarded_count, is_verified, session_data_json
                FROM im_room_key_backups
                WHERE user_id = ? AND version = ? AND room_id = ?
                """,
                rs -> {
                    sessions.put(rs.getString("session_id"), formatSessionRow(
                            rs.getInt("first_message_index"),
                            rs.getInt("forwarded_count"),
                            rs.getBoolean("is_verified"),
                            rs.getString("session_data_json")
                    ));
                },
                ctx.userId(), version, roomId
        );
        return Map.of("sessions", sessions);
    }

    public Map<String, Object> getSessionKey(AuthContext ctx, String versionStr, String roomId, String sessionId) {
        long version = ensureVersionExists(ctx.userId(), versionStr);
        List<Map<String, Object>> rows = jdbc.query("""
                SELECT first_message_index, forwarded_count, is_verified, session_data_json
                FROM im_room_key_backups
                WHERE user_id = ? AND version = ? AND room_id = ? AND session_id = ?
                """,
                (rs, rn) -> formatSessionRow(
                        rs.getInt("first_message_index"),
                        rs.getInt("forwarded_count"),
                        rs.getBoolean("is_verified"),
                        rs.getString("session_data_json")
                ),
                ctx.userId(), version, roomId, sessionId
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Backup session key not found");
        }
        return rows.getFirst();
    }

    @Transactional
    public Map<String, Object> deleteKeys(AuthContext ctx, String versionStr, String roomId, String sessionId) {
        long version = ensureVersionExists(ctx.userId(), versionStr);
        if (roomId == null) {
            jdbc.update("DELETE FROM im_room_key_backups WHERE user_id = ? AND version = ?", ctx.userId(), version);
        } else if (sessionId == null) {
            jdbc.update("DELETE FROM im_room_key_backups WHERE user_id = ? AND version = ? AND room_id = ?",
                    ctx.userId(), version, roomId);
        } else {
            jdbc.update("DELETE FROM im_room_key_backups WHERE user_id = ? AND version = ? AND room_id = ? AND session_id = ?",
                    ctx.userId(), version, roomId, sessionId);
        }
        return bumpEtagAndCount(ctx.userId(), version);
    }

    /**
     * Matrix Spec merge rule: replace existing backup key only if the new key is "better":
     * 1. verified > unverified
     * 2. lower first_message_index
     * 3. lower forwarded_count
     */
    private void upsertSessionKey(String userId, long version, String roomId, String sessionId, JsonNode data) {
        int newFirstIdx = data.path("first_message_index").asInt(0);
        int newForwarded = data.path("forwarded_count").asInt(0);
        boolean newVerified = data.path("is_verified").asBoolean(false);
        JsonNode sessionData = data.path("session_data");
        if (!sessionData.isObject()) return;
        String sessionDataJson = jsonMapper.writeValueAsString(sessionData);

        List<Map<String, Object>> existing = jdbc.queryForList("""
                SELECT first_message_index, forwarded_count, is_verified
                FROM im_room_key_backups
                WHERE user_id = ? AND version = ? AND room_id = ? AND session_id = ?
                """, userId, version, roomId, sessionId);

        if (existing.isEmpty()) {
            jdbc.update("""
                    INSERT INTO im_room_key_backups
                        (user_id, version, room_id, session_id, first_message_index, forwarded_count, is_verified, session_data_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """, userId, version, roomId, sessionId, newFirstIdx, newForwarded, newVerified, sessionDataJson);
        } else {
            Map<String, Object> cur = existing.getFirst();
            boolean curVerified = Boolean.TRUE.equals(cur.get("is_verified"));
            int curFirstIdx = ((Number) cur.get("first_message_index")).intValue();
            int curForwarded = ((Number) cur.get("forwarded_count")).intValue();

            boolean isBetter = (newVerified && !curVerified)
                    || (newVerified == curVerified && newFirstIdx < curFirstIdx)
                    || (newVerified == curVerified && newFirstIdx == curFirstIdx && newForwarded < curForwarded);

            if (isBetter) {
                jdbc.update("""
                        UPDATE im_room_key_backups
                        SET first_message_index = ?, forwarded_count = ?, is_verified = ?, session_data_json = ?
                        WHERE user_id = ? AND version = ? AND room_id = ? AND session_id = ?
                        """, newFirstIdx, newForwarded, newVerified, sessionDataJson, userId, version, roomId, sessionId);
            }
        }
    }

    private Map<String, Object> formatVersionRow(String userId, Map<String, Object> row) {
        long version = ((Number) row.get("version")).longValue();
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_room_key_backups WHERE user_id = ? AND version = ?",
                Integer.class, userId, version
        );
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("version", String.valueOf(version));
        resp.put("algorithm", row.get("algorithm"));
        resp.put("auth_data", jsonMapper.readTree((String) row.get("auth_data_json")));
        resp.put("count", count != null ? count : 0);
        resp.put("etag", String.valueOf(((Number) row.get("etag")).longValue()));
        return resp;
    }

    private Map<String, Object> formatSessionRow(int firstIdx, int forwarded, boolean verified, String sessionDataJson) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("first_message_index", firstIdx);
        m.put("forwarded_count", forwarded);
        m.put("is_verified", verified);
        m.put("session_data", jsonMapper.readTree(sessionDataJson));
        return m;
    }

    private Map<String, Object> bumpEtagAndCount(String userId, long version) {
        Long newEtag = jdbc.queryForObject("""
                UPDATE im_room_key_backup_versions
                SET etag = etag + 1
                WHERE user_id = ? AND version = ?
                RETURNING etag
                """, Long.class, userId, version);
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_room_key_backups WHERE user_id = ? AND version = ?",
                Integer.class, userId, version
        );
        return Map.of(
                "count", count != null ? count : 0,
                "etag", String.valueOf(newEtag != null ? newEtag : 1L)
        );
    }

    private long ensureLatestVersion(String userId, String versionStr) {
        long requested = parseVersion(versionStr);
        List<Long> latest = jdbc.query(
                "SELECT version FROM im_room_key_backup_versions WHERE user_id = ? AND deleted = FALSE ORDER BY version DESC LIMIT 1",
                (rs, rn) -> rs.getLong("version"),
                userId
        );
        if (latest.isEmpty()) {
            throw MatrixException.notFound("No active room key backup version");
        }
        if (latest.getFirst() != requested) {
            throw new MatrixException(HttpStatus.FORBIDDEN, "M_WRONG_ROOM_KEYS_VERSION",
                    "Current backup version is {0}", latest.getFirst());
        }
        return requested;
    }

    private long ensureVersionExists(String userId, String versionStr) {
        long version = parseVersion(versionStr);
        Integer cnt = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_room_key_backup_versions WHERE user_id = ? AND version = ? AND deleted = FALSE",
                Integer.class, userId, version
        );
        if (cnt == null || cnt == 0) {
            throw MatrixException.notFound("Room key backup version not found: {0}", versionStr);
        }
        return version;
    }

    private long parseVersion(String versionStr) {
        if (versionStr == null || versionStr.isBlank()) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Missing version parameter");
        }
        try {
            return Long.parseLong(versionStr.trim());
        } catch (NumberFormatException e) {
            throw MatrixException.notFound("Invalid backup version: {0}", versionStr);
        }
    }
}
