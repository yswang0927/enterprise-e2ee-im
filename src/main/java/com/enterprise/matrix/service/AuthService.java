package com.enterprise.matrix.service;

import com.enterprise.matrix.config.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.regex.Pattern;

@Service
public class AuthService {

    private static final Logger log = LoggerFactory.getLogger(AuthService.class);
    private static final String CONFIG_KEY_ADMIN_INITIALIZED = "admin_initialized";
    private static final Pattern USERNAME_PATTERN = Pattern.compile("^[a-z0-9._=-]{3,64}$");
    private static final Set<String> VALID_ROLES = Set.of("USER", "ADMIN");

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate namedJdbc;
    private final MatrixIdUtil idUtil;
    private final JsonMapper jsonMapper;
    private final SyncNotifier syncNotifier;
    private final ClusterSupport cluster;
    private final MatrixProperties props;
    private final LoginRateLimiter rateLimiter;
    private final AuditService auditService;
    private final MatrixMetrics metrics;
    private final TransactionTemplate txTemplate;
    private final BCryptPasswordEncoder passwordEncoder = new BCryptPasswordEncoder(10);

    public AuthService(
            JdbcTemplate jdbc,
            NamedParameterJdbcTemplate namedJdbc,
            MatrixIdUtil idUtil,
            JsonMapper jsonMapper,
            SyncNotifier syncNotifier,
            ClusterSupport cluster,
            MatrixProperties props,
            LoginRateLimiter rateLimiter,
            AuditService auditService,
            MatrixMetrics metrics,
            PlatformTransactionManager transactionManager
    ) {
        this.jdbc = jdbc;
        this.namedJdbc = namedJdbc;
        this.idUtil = idUtil;
        this.jsonMapper = jsonMapper;
        this.syncNotifier = syncNotifier;
        this.cluster = cluster;
        this.props = props;
        this.rateLimiter = rateLimiter;
        this.auditService = auditService;
        this.metrics = metrics;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public String hashPassword(String rawPassword) {
        return passwordEncoder.encode(rawPassword);
    }

    public boolean verifyUserPassword(String userId, String rawPassword) {
        if (userId == null || userId.isBlank() || rawPassword == null || rawPassword.isBlank()) {
            return false;
        }
        List<Map<String, Object>> found = jdbc.queryForList(
                "SELECT password_hash, disabled FROM im_users WHERE user_id = ?",
                userId
        );
        if (found.isEmpty()) {
            return false;
        }
        Map<String, Object> row = found.getFirst();
        if (Boolean.TRUE.equals(row.get("disabled"))) {
            return false;
        }
        String stored = (String) row.get("password_hash");
        if (stored == null || stored.isBlank()) {
            return false;
        }
        stored = stored.trim();
        if (stored.startsWith("$2a$") || stored.startsWith("$2b$") || stored.startsWith("$2y$")) {
            return passwordEncoder.matches(rawPassword, stored);
        }
        String candidateHex = idUtil.sha256Hex(rawPassword);
        boolean matched = MessageDigest.isEqual(
                stored.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8),
                candidateHex.toLowerCase(Locale.ROOT).getBytes(StandardCharsets.UTF_8)
        );
        if (matched) {
            jdbc.update(
                    "UPDATE im_users SET password_hash = ?, password_updated_at = ? WHERE user_id = ?",
                    passwordEncoder.encode(rawPassword), System.currentTimeMillis(), userId
            );
        }
        return matched;
    }

    public AuthContext authenticate(String token) {
        long now = System.currentTimeMillis();
        List<Map<String, Object>> list = jdbc.queryForList("""
                SELECT t.user_id, t.device_id, t.token, t.expires_at, u.disabled
                FROM im_access_tokens t
                JOIN im_users u ON t.user_id = u.user_id
                WHERE t.token = ?
                """, token);
        if (list.isEmpty()) {
            return null;
        }
        Map<String, Object> row = list.getFirst();
        if (Boolean.TRUE.equals(row.get("disabled"))) {
            jdbc.update("DELETE FROM im_access_tokens WHERE token = ?", token);
            return null;
        }
        Number expiresAt = (Number) row.get("expires_at");
        if (expiresAt != null && expiresAt.longValue() <= now) {
            jdbc.update("DELETE FROM im_access_tokens WHERE token = ?", token);
            return null;
        }
        return new AuthContext(
                (String) row.get("user_id"),
                (String) row.get("device_id"),
                (String) row.get("token")
        );
    }

    @Scheduled(fixedDelay = 3_600_000L)
    public void cleanupExpiredTokens() {
        if (!cluster.tryAcquireLease("cleanup-expired-tokens", 300)) {
            return;
        }
        int removed = jdbc.update(
                "DELETE FROM im_access_tokens WHERE expires_at IS NOT NULL AND expires_at <= ?",
                System.currentTimeMillis()
        );
        if (removed > 0) {
            log.info("Purged {} expired access token(s)", removed);
        }
    }

    // ==================== Login / Register / Account Lifecycle ====================

    @Transactional
    public Map<String, Object> login(JsonNode body) {
        String clientIp = ClientIpContext.get();
        // 1. IP sliding-window rate limit BEFORE any DB or BCrypt work
        try {
            rateLimiter.checkIpRateLimit("login", clientIp);
        } catch (MatrixException ex) {
            auditService.record(null, null, "LOGIN_RATE_LIMITED", "IP", clientIp, "DENIED",
                    Map.of("retry_after_ms", ex.getRetryAfterMs() != null ? ex.getRetryAfterMs() : 0L));
            throw ex;
        }

        String type = body.path("type").asString("");
        if (!"m.login.password".equals(type)) {
            throw MatrixException.badRequest("M_UNKNOWN", "Only m.login.password is supported");
        }

        String rawUser = body.path("identifier").path("user").asString("");
        if (rawUser.isBlank()) {
            rawUser = body.path("user").asString("");
        }
        String password = body.path("password").asString("");
        if (rawUser.isBlank() || password.isBlank()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Missing user or password");
        }

        String userId = idUtil.normalizeUserId(rawUser);

        // 2. Per-account brute-force lockout check BEFORE running BCrypt (prevents CPU DoS)
        try {
            rateLimiter.checkAccountNotLocked(userId);
        } catch (MatrixException ex) {
            auditService.record(userId, null, "LOGIN_LOCKED", "USER", userId, "DENIED",
                    Map.of("retry_after_ms", ex.getRetryAfterMs() != null ? ex.getRetryAfterMs() : 0L));
            throw ex;
        }

        // 3. Check disabled status explicitly
        List<Boolean> disabledRows = jdbc.query(
                "SELECT disabled FROM im_users WHERE user_id = ?",
                (rs, rn) -> rs.getBoolean("disabled"),
                userId
        );
        if (!disabledRows.isEmpty() && Boolean.TRUE.equals(disabledRows.getFirst())) {
            metrics.recordLogin("disabled");
            auditService.record(userId, null, "LOGIN_FAILED", "USER", userId, "DENIED",
                    Map.of("reason", "account_disabled"));
            throw MatrixException.forbidden("M_USER_DEACTIVATED", "This account has been deactivated");
        }

        if (!verifyUserPassword(userId, password)) {
            long lockMs = rateLimiter.recordLoginFailure(userId);
            metrics.recordLogin(lockMs > 0 ? "locked" : "failed");
            auditService.record(userId, null, lockMs > 0 ? "LOGIN_LOCKED" : "LOGIN_FAILED",
                    "USER", userId, "FAILED",
                    lockMs > 0 ? Map.of("lockout_ms", lockMs) : Map.of("reason", "invalid_credentials"));
            if (lockMs > 0) {
                throw MatrixException.limitExceeded(lockMs, "Too many failed login attempts; account temporarily locked");
            }
            throw MatrixException.forbidden("Invalid username or password");
        }

        // 4. Success: reset failure counters and issue device + token
        rateLimiter.clearLoginFailures(userId);
        String deviceId = body.path("device_id").asString("");
        if (deviceId.isBlank()) {
            deviceId = idUtil.newDeviceId();
        }
        String deviceName = body.path("initial_device_display_name").asString("Enterprise Web Client");
        Map<String, Object> resp = issueSessionForUser(userId, deviceId, deviceName);

        metrics.recordLogin("success");
        auditService.record(userId, deviceId, "LOGIN_SUCCESS", "DEVICE", deviceId, "SUCCESS",
                Map.of("device_name", deviceName));
        return resp;
    }

    public Map<String, Object> checkUsernameAvailable(String rawUsername) {
        String clean = sanitizeLocalpart(rawUsername);
        String userId = "@" + clean + ":" + idUtil.serverName();
        Integer cnt = jdbc.queryForObject("SELECT COUNT(*) FROM im_users WHERE user_id = ? OR username = ?",
                Integer.class, userId, clean);
        if (cnt != null && cnt > 0) {
            throw MatrixException.badRequest("M_USER_IN_USE", "Username is already taken: {0}", clean);
        }
        return Map.of("available", true);
    }

    @Transactional
    public Map<String, Object> register(JsonNode body) {
        String clientIp = ClientIpContext.get();
        rateLimiter.checkIpRateLimit("register", clientIp);

        MatrixProperties.Security sec = props.security();
        if (!sec.registrationEnabled()) {
            auditService.record(null, null, "REGISTER", "USER", body != null ? body.path("username").asString("") : "",
                    "DENIED", Map.of("reason", "registration_disabled"));
            throw MatrixException.forbidden("Self-registration is disabled on this server; contact your administrator");
        }

        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Invalid registration payload");
        }

        String requiredToken = sec.registrationToken();
        if (!requiredToken.isBlank()) {
            JsonNode authNode = body.get("auth");
            String supplied = body.path("registration_token").asString("");
            if (supplied.isBlank() && authNode != null && authNode.isObject()) {
                supplied = authNode.path("token").asString("");
            }
            if (supplied.isBlank()) {
                String sessionId = UUID.randomUUID().toString();
                throw new MatrixUiaaException(Map.of(
                        "flows", List.of(Map.of("stages", List.of("m.login.registration_token"))),
                        "params", Map.of(),
                        "session", sessionId
                ));
            }
            if (!MessageDigest.isEqual(
                    requiredToken.getBytes(StandardCharsets.UTF_8),
                    supplied.getBytes(StandardCharsets.UTF_8))) {
                auditService.record(null, null, "REGISTER", "USER", body.path("username").asString(""),
                        "DENIED", Map.of("reason", "invalid_registration_token"));
                throw MatrixException.forbidden("Invalid registration token");
            }
        }

        String username = sanitizeLocalpart(body.path("username").asString(""));
        String password = body.path("password").asString("");
        validatePasswordPolicy(password);

        String displayName = body.path("display_name").asString("");
        if (displayName.isBlank()) {
            displayName = username;
        }
        String department = body.path("department").asString("");
        String userId = "@" + username + ":" + idUtil.serverName();
        long now = System.currentTimeMillis();

        try {
            jdbc.update("""
                    INSERT INTO im_users (user_id, username, display_name, department, password_hash, role, disabled, password_updated_at, created_at)
                    VALUES (?, ?, ?, ?, ?, 'USER', FALSE, ?, ?)
                    """, userId, username, displayName, department.isBlank() ? null : department,
                    passwordEncoder.encode(password), now, now);
        } catch (DataIntegrityViolationException ex) {
            throw MatrixException.badRequest("M_USER_IN_USE", "Username is already taken: {0}", username);
        }

        boolean inhibitLogin = body.path("inhibit_login").asBoolean(false);
        metrics.recordRegistration("self");
        if (inhibitLogin) {
            auditService.record(userId, null, "REGISTER", "USER", userId, "SUCCESS", Map.of("inhibit_login", true));
            return Map.of("user_id", userId, "home_server", idUtil.serverName());
        }

        String deviceId = body.path("device_id").asString("");
        if (deviceId.isBlank()) {
            deviceId = idUtil.newDeviceId();
        }
        String deviceName = body.path("initial_device_display_name").asString("Enterprise Web Client");
        Map<String, Object> resp = issueSessionForUser(userId, deviceId, deviceName);
        auditService.record(userId, deviceId, "REGISTER", "USER", userId, "SUCCESS", Map.of("device_id", deviceId));
        return resp;
    }

    @Transactional
    public void changePassword(AuthContext ctx, JsonNode body) {
        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Missing request body");
        }
        String newPassword = body.path("new_password").asString("");
        validatePasswordPolicy(newPassword);

        // Standard Matrix UIAA verification of current password
        JsonNode authNode = body.get("auth");
        String sessionId = (authNode != null && authNode.has("session") && !authNode.path("session").asString("").isBlank())
                ? authNode.path("session").asString()
                : UUID.randomUUID().toString();
        if (authNode == null || !authNode.isObject() || !"m.login.password".equals(authNode.path("type").asString(""))) {
            throw MatrixUiaaException.passwordChallenge(sessionId, null);
        }
        String oldPassword = authNode.path("password").asString("");
        if (!verifyUserPassword(ctx.userId(), oldPassword)) {
            auditService.record(ctx.userId(), ctx.deviceId(), "PASSWORD_CHANGE", "USER", ctx.userId(),
                    "DENIED", Map.of("reason", "wrong_current_password"));
            throw MatrixUiaaException.passwordChallenge(sessionId, "Invalid current password");
        }

        jdbc.update(
                "UPDATE im_users SET password_hash = ?, password_updated_at = ? WHERE user_id = ?",
                passwordEncoder.encode(newPassword), System.currentTimeMillis(), ctx.userId()
        );

        boolean logoutDevices = body.path("logout_devices").asBoolean(true);
        if (logoutDevices) {
            revokeAllOtherDevices(ctx.userId(), ctx.deviceId());
        }
        rateLimiter.clearLoginFailures(ctx.userId());

        auditService.record(ctx.userId(), ctx.deviceId(), "PASSWORD_CHANGE", "USER", ctx.userId(),
                "SUCCESS", Map.of("logout_devices", logoutDevices));
    }

    @Transactional
    public Map<String, Object> deactivateAccount(AuthContext ctx, JsonNode body) {
        JsonNode authNode = (body != null && body.isObject()) ? body.get("auth") : null;
        String sessionId = (authNode != null && authNode.has("session") && !authNode.path("session").asString("").isBlank())
                ? authNode.path("session").asString()
                : UUID.randomUUID().toString();
        if (authNode == null || !authNode.isObject() || !"m.login.password".equals(authNode.path("type").asString(""))) {
            throw MatrixUiaaException.passwordChallenge(sessionId, null);
        }
        String password = authNode.path("password").asString("");
        if (!verifyUserPassword(ctx.userId(), password)) {
            auditService.record(ctx.userId(), ctx.deviceId(), "ACCOUNT_DEACTIVATE", "USER", ctx.userId(),
                    "DENIED", Map.of("reason", "wrong_password"));
            throw MatrixUiaaException.passwordChallenge(sessionId, "Invalid password");
        }

        jdbc.update("UPDATE im_users SET disabled = TRUE WHERE user_id = ?", ctx.userId());
        revokeAllDevices(ctx.userId());
        auditService.record(ctx.userId(), ctx.deviceId(), "ACCOUNT_DEACTIVATE", "USER", ctx.userId(), "SUCCESS", Map.of());
        return Map.of("id_server_unbind_result", "no-support");
    }

    @Transactional
    public void logout(AuthContext ctx) {
        deleteDevice(ctx, ctx.deviceId());
        auditService.record(ctx.userId(), ctx.deviceId(), "LOGOUT", "DEVICE", ctx.deviceId(), "SUCCESS", Map.of());
    }

    @Transactional
    public void logoutAll(AuthContext ctx) {
        revokeAllDevices(ctx.userId());
        auditService.record(ctx.userId(), ctx.deviceId(), "LOGOUT_ALL", "USER", ctx.userId(), "SUCCESS", Map.of());
    }

    // ==================== Enterprise Admin Bootstrap & Account Management ====================

    public boolean isAdminInitialized() {
        Integer adminCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_users WHERE role = 'ADMIN'",
                Integer.class
        );
        if (adminCount != null && adminCount > 0) {
            return true;
        }
        Integer cfgCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_system_config WHERE config_key = ?",
                Integer.class,
                CONFIG_KEY_ADMIN_INITIALIZED
        );
        return cfgCount != null && cfgCount > 0;
    }

    public Map<String, Object> getAdminBootstrapStatus() {
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("initialized", isAdminInitialized());
        resp.put("server_name", idUtil.serverName());
        resp.put("password_min_length", props.security().passwordMinLength());
        return resp;
    }

    /**
     * One-time atomic initial administrator setup when no ADMIN account exists yet.
     * Protected by IP rate limiting and a database-agnostic PRIMARY KEY fence on im_system_config
     * so concurrent requests across cluster nodes can never create multiple initial admins.
     */
    public Map<String, Object> bootstrapAdmin(JsonNode body) {
        String clientIp = ClientIpContext.get();
        rateLimiter.checkIpRateLimit("admin_bootstrap", clientIp);

        if (isAdminInitialized()) {
            auditService.record(null, null, "ADMIN_BOOTSTRAP", "SYSTEM", CONFIG_KEY_ADMIN_INITIALIZED,
                    "DENIED", Map.of("reason", "already_initialized"));
            throw MatrixException.forbidden("Admin account has already been initialized");
        }

        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Invalid bootstrap payload");
        }

        String username = sanitizeLocalpart(body.path("username").asString(""));
        String password = body.path("password").asString("");
        String confirmPassword = body.path("confirm_password").asString("");
        validatePasswordPolicy(password);
        if (!password.equals(confirmPassword)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Password and confirm_password do not match");
        }

        String displayName = body.path("display_name").asString("").trim();
        if (displayName.isBlank()) {
            displayName = "系统管理员";
        }
        String department = body.path("department").asString("").trim();
        String userId = "@" + username + ":" + idUtil.serverName();
        String encodedHash = passwordEncoder.encode(password);
        long now = System.currentTimeMillis();

        final String finalDisplayName = displayName;
        final String finalDepartment = department.isBlank() ? null : department;

        try {
            txTemplate.executeWithoutResult(status -> {
                Integer existingAdmins = jdbc.queryForObject(
                        "SELECT COUNT(*) FROM im_users WHERE role = 'ADMIN'",
                        Integer.class
                );
                if (existingAdmins != null && existingAdmins > 0) {
                    throw MatrixException.forbidden("Admin account has already been initialized");
                }
                // Atomic database-agnostic lock row (PK violation rejects concurrent second bootstrap)
                jdbc.update(
                        "INSERT INTO im_system_config (config_key, config_value, updated_at) VALUES (?, ?, ?)",
                        CONFIG_KEY_ADMIN_INITIALIZED, userId, now
                );
                jdbc.update("""
                        INSERT INTO im_users (user_id, username, display_name, department, password_hash, role, disabled, password_updated_at, created_at)
                        VALUES (?, ?, ?, ?, ?, 'ADMIN', FALSE, ?, ?)
                        """, userId, username, finalDisplayName, finalDepartment, encodedHash, now, now);
            });
        } catch (DataIntegrityViolationException ex) {
            if (isAdminInitialized()) {
                auditService.record(null, null, "ADMIN_BOOTSTRAP", "SYSTEM", CONFIG_KEY_ADMIN_INITIALIZED,
                        "DENIED", Map.of("reason", "concurrent_already_initialized"));
                throw MatrixException.forbidden("Admin account has already been initialized");
            }
            throw MatrixException.badRequest("M_USER_IN_USE", "Username already exists: {0}", username);
        }

        metrics.recordRegistration("bootstrap");
        auditService.record(userId, null, "ADMIN_BOOTSTRAP", "USER", userId,
                "SUCCESS", Map.of("role", "ADMIN", "display_name", finalDisplayName));

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("user_id", userId);
        resp.put("username", username);
        resp.put("display_name", finalDisplayName);
        resp.put("role", "ADMIN");
        return resp;
    }

    public void requireAdmin(AuthContext ctx) {
        List<String> roles = jdbc.query(
                "SELECT role FROM im_users WHERE user_id = ? AND disabled = FALSE",
                (rs, rn) -> rs.getString("role"),
                ctx.userId()
        );
        if (roles.isEmpty() || !"ADMIN".equalsIgnoreCase(roles.getFirst())) {
            auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_ACCESS_DENIED", "USER", ctx.userId(),
                    "DENIED", Map.of("reason", "admin_role_required"));
            throw MatrixException.forbidden("Admin privilege required");
        }
    }

    public Map<String, Object> getAdminProfile(AuthContext ctx) {
        requireAdmin(ctx);
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT user_id, username, display_name, department, role, created_at
                FROM im_users
                WHERE user_id = ?
                """, ctx.userId());
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Admin user not found");
        }
        Map<String, Object> r = rows.getFirst();
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("user_id", r.get("user_id"));
        resp.put("username", r.get("username"));
        resp.put("display_name", r.get("display_name"));
        resp.put("department", r.get("department"));
        resp.put("role", r.get("role"));
        resp.put("device_id", ctx.deviceId());
        resp.put("server_name", idUtil.serverName());
        resp.put("password_min_length", props.security().passwordMinLength());
        return resp;
    }

    public Map<String, Object> adminGetOverview(AuthContext ctx) {
        requireAdmin(ctx);
        long now = System.currentTimeMillis();
        long since24h = now - 86_400_000L;

        long totalUsers = queryCount("SELECT COUNT(*) FROM im_users");
        long disabledUsers = queryCount("SELECT COUNT(*) FROM im_users WHERE disabled = TRUE");
        long adminUsers = queryCount("SELECT COUNT(*) FROM im_users WHERE role = 'ADMIN'");
        long totalDevices = queryCount("SELECT COUNT(*) FROM im_devices");
        long activeTokens = queryCount("SELECT COUNT(*) FROM im_access_tokens WHERE expires_at IS NULL OR expires_at > ?", now);
        long totalRooms = queryCount("SELECT COUNT(*) FROM im_rooms");
        long directRooms = queryCount("SELECT COUNT(*) FROM im_rooms WHERE is_direct = TRUE");
        long hotEvents = queryCount("SELECT COUNT(*) FROM im_events");
        long archivedEvents = queryCount("SELECT COUNT(*) FROM im_events_archive");
        long mediaFiles = queryCount("SELECT COUNT(*) FROM im_media");
        long mediaBytes = queryCount("SELECT COALESCE(SUM(file_size), 0) FROM im_media");
        long totalAuditLogs = queryCount("SELECT COUNT(*) FROM im_audit_logs");
        long last24hAuditLogs = queryCount("SELECT COUNT(*) FROM im_audit_logs WHERE created_at >= ?", since24h);

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("users", Map.of(
                "total", totalUsers,
                "active", Math.max(0L, totalUsers - disabledUsers),
                "disabled", disabledUsers,
                "admins", adminUsers
        ));
        resp.put("devices", Map.of(
                "total", totalDevices,
                "active_tokens", activeTokens
        ));
        resp.put("rooms", Map.of(
                "total", totalRooms,
                "direct", directRooms,
                "group", Math.max(0L, totalRooms - directRooms)
        ));
        resp.put("events", Map.of(
                "hot_count", hotEvents,
                "archived_count", archivedEvents
        ));
        resp.put("media", Map.of(
                "file_count", mediaFiles,
                "total_bytes", mediaBytes
        ));
        resp.put("audit", Map.of(
                "total_logs", totalAuditLogs,
                "last_24h_logs", last24hAuditLogs
        ));
        Map<String, Object> runtime = new LinkedHashMap<>();
        runtime.put("server_name", idUtil.serverName());
        runtime.put("cluster_mode", cluster.isClustered() ? "hazelcast" : "local");
        runtime.put("node_id", cluster.localNodeId());
        runtime.put("cluster_leader", cluster.isClusterLeader());
        runtime.put("active_sync_longpolls", syncNotifier.activeWaiterCount());
        runtime.put("dm_auto_join", props.dmAutoJoin());
        runtime.put("group_auto_join", props.groupAutoJoin());
        runtime.put("registration_enabled", props.security().registrationEnabled());
        resp.put("runtime", runtime);
        return resp;
    }

    public Map<String, Object> adminListUsers(
            AuthContext ctx, String search, Boolean disabled, String role, int limit, int offset
    ) {
        requireAdmin(ctx);
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        int safeOffset = Math.max(offset, 0);

        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> params = new ArrayList<>();
        if (search != null && !search.isBlank()) {
            String like = "%" + search.trim().toLowerCase(Locale.ROOT) + "%";
            where.append(" AND (LOWER(user_id) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(COALESCE(department, '')) LIKE ?)");
            params.add(like);
            params.add(like);
            params.add(like);
        }
        if (disabled != null) {
            where.append(" AND disabled = ?");
            params.add(disabled);
        }
        if (role != null && !role.isBlank()) {
            where.append(" AND role = ?");
            params.add(role.trim().toUpperCase(Locale.ROOT));
        }

        Long total = jdbc.queryForObject("SELECT COUNT(*) FROM im_users" + where, Long.class, params.toArray());

        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(safeLimit);
        pageParams.add(safeOffset);

        List<Map<String, Object>> users = jdbc.query(
                "SELECT user_id, username, display_name, department, avatar_url, role, disabled, password_updated_at, created_at " +
                "FROM im_users" + where + " ORDER BY created_at DESC, username ASC LIMIT ? OFFSET ?",
                (rs, rn) -> {
                    Map<String, Object> u = new LinkedHashMap<>();
                    u.put("user_id", rs.getString("user_id"));
                    u.put("username", rs.getString("username"));
                    u.put("display_name", rs.getString("display_name"));
                    u.put("department", rs.getString("department"));
                    u.put("avatar_url", rs.getString("avatar_url"));
                    u.put("role", rs.getString("role"));
                    u.put("disabled", rs.getBoolean("disabled"));
                    Object pUpd = rs.getObject("password_updated_at");
                    u.put("password_updated_at", pUpd != null ? ((Number) pUpd).longValue() : null);
                    u.put("created_at", rs.getLong("created_at"));
                    return u;
                },
                pageParams.toArray()
        );

        // Batch-load device counts (zero N+1) and live brute-force lockout state
        if (!users.isEmpty()) {
            List<String> userIds = users.stream().map(u -> (String) u.get("user_id")).toList();
            Map<String, Integer> devCounts = new HashMap<>();
            namedJdbc.query(
                    "SELECT user_id, COUNT(*) AS cnt FROM im_devices WHERE user_id IN (:userIds) GROUP BY user_id",
                    Map.of("userIds", userIds),
                    rs -> {
                        devCounts.put(rs.getString("user_id"), rs.getInt("cnt"));
                    }
            );
            for (Map<String, Object> u : users) {
                String uid = (String) u.get("user_id");
                long lockMs = rateLimiter.getAccountLockoutRemainingMs(uid);
                u.put("device_count", devCounts.getOrDefault(uid, 0));
                u.put("locked", lockMs > 0);
                u.put("lockout_remaining_ms", lockMs);
            }
        }

        return Map.of("total", total == null ? 0L : total, "limit", safeLimit, "offset", safeOffset, "users", users);
    }

    public Map<String, Object> adminGetUserDevices(AuthContext ctx, String targetUserId) {
        requireAdmin(ctx);
        String normalized = idUtil.normalizeUserId(targetUserId);
        long exists = queryCount("SELECT COUNT(*) FROM im_users WHERE user_id = ?", normalized);
        if (exists == 0) {
            throw MatrixException.notFound("User not found: {0}", normalized);
        }
        long now = System.currentTimeMillis();
        List<Map<String, Object>> devices = jdbc.query("""
                SELECT d.device_id, d.display_name, d.device_keys_json, d.last_seen_ts, d.created_at,
                       (SELECT COUNT(*) FROM im_access_tokens t
                        WHERE t.user_id = d.user_id AND t.device_id = d.device_id
                          AND (t.expires_at IS NULL OR t.expires_at > ?)) AS active_tokens
                FROM im_devices d
                WHERE d.user_id = ?
                ORDER BY d.last_seen_ts DESC
                """,
                (rs, rn) -> {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("device_id", rs.getString("device_id"));
                    d.put("display_name", rs.getString("display_name"));
                    String dk = rs.getString("device_keys_json");
                    d.put("has_e2ee_keys", dk != null && !dk.isBlank());
                    d.put("last_seen_ts", rs.getLong("last_seen_ts"));
                    d.put("created_at", rs.getLong("created_at"));
                    d.put("active_tokens", rs.getInt("active_tokens"));
                    return d;
                },
                now, normalized
        );
        return Map.of("user_id", normalized, "devices", devices);
    }

    @Transactional
    public void adminRevokeUserDevice(AuthContext ctx, String targetUserId, String deviceId) {
        requireAdmin(ctx);
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (ctx.userId().equals(normalized) && ctx.deviceId().equals(deviceId)) {
            throw MatrixException.forbidden("Cannot revoke your own active admin session device");
        }
        int deleted = jdbc.update("DELETE FROM im_devices WHERE user_id = ? AND device_id = ?", normalized, deviceId);
        if (deleted == 0) {
            throw MatrixException.notFound("Device not found: {0}", deviceId);
        }
        jdbc.update("DELETE FROM im_access_tokens WHERE user_id = ? AND device_id = ?", normalized, deviceId);
        jdbc.update("DELETE FROM im_one_time_keys WHERE user_id = ? AND device_id = ?", normalized, deviceId);
        jdbc.update("DELETE FROM im_fallback_keys WHERE user_id = ? AND device_id = ?", normalized, deviceId);
        jdbc.update("DELETE FROM im_to_device_messages WHERE target_user_id = ? AND target_device_id = ?", normalized, deviceId);

        String cacheKey = normalized + "|" + deviceId;
        cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey);
        syncNotifier.afterCommit(() -> cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey));
        notifyDeviceListChange(normalized);

        auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_DEVICE_REVOKE", "DEVICE", deviceId,
                "SUCCESS", Map.of("target_user", normalized));
    }

    public Map<String, Object> adminListRooms(
            AuthContext ctx, String search, Boolean isDirect, int limit, int offset
    ) {
        requireAdmin(ctx);
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        int safeOffset = Math.max(offset, 0);

        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> params = new ArrayList<>();
        if (search != null && !search.isBlank()) {
            String like = "%" + search.trim().toLowerCase(Locale.ROOT) + "%";
            where.append(" AND (LOWER(r.room_id) LIKE ? OR LOWER(r.creator) LIKE ?)");
            params.add(like);
            params.add(like);
        }
        if (isDirect != null) {
            where.append(" AND r.is_direct = ?");
            params.add(isDirect);
        }

        Long total = jdbc.queryForObject("SELECT COUNT(*) FROM im_rooms r" + where, Long.class, params.toArray());

        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(safeLimit);
        pageParams.add(safeOffset);

        List<Map<String, Object>> rooms = jdbc.query(
                "SELECT r.room_id, r.creator, r.is_direct, r.created_at, " +
                "  (SELECT COUNT(*) FROM im_room_members rm WHERE rm.room_id = r.room_id AND rm.membership = 'join') AS joined_count, " +
                "  (SELECT COUNT(*) FROM im_room_members rm WHERE rm.room_id = r.room_id AND rm.membership = 'invite') AS invited_count, " +
                "  (SELECT COUNT(*) FROM im_events e WHERE e.room_id = r.room_id) AS event_count " +
                "FROM im_rooms r" + where + " ORDER BY r.created_at DESC LIMIT ? OFFSET ?",
                (rs, rn) -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("room_id", rs.getString("room_id"));
                    row.put("creator", rs.getString("creator"));
                    row.put("is_direct", rs.getBoolean("is_direct"));
                    row.put("created_at", rs.getLong("created_at"));
                    row.put("joined_count", rs.getInt("joined_count"));
                    row.put("invited_count", rs.getInt("invited_count"));
                    row.put("event_count", rs.getLong("event_count"));
                    return row;
                },
                pageParams.toArray()
        );

        return Map.of("total", total == null ? 0L : total, "limit", safeLimit, "offset", safeOffset, "rooms", rooms);
    }

    @Transactional
    public Map<String, Object> adminCreateUser(AuthContext ctx, JsonNode body) {
        requireAdmin(ctx);
        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Invalid user payload");
        }
        String username = sanitizeLocalpart(body.path("username").asString(""));
        String password = body.path("password").asString("");
        validatePasswordPolicy(password);

        String displayName = body.path("display_name").asString("");
        if (displayName.isBlank()) displayName = username;
        String department = body.path("department").asString("");
        String role = body.path("role").asString("USER").trim().toUpperCase(Locale.ROOT);
        if (!VALID_ROLES.contains(role)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Invalid role: {0}", role);
        }

        String userId = "@" + username + ":" + idUtil.serverName();
        long now = System.currentTimeMillis();
        try {
            jdbc.update("""
                    INSERT INTO im_users (user_id, username, display_name, department, password_hash, role, disabled, password_updated_at, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, FALSE, ?, ?)
                    """, userId, username, displayName, department.isBlank() ? null : department,
                    passwordEncoder.encode(password), role, now, now);
        } catch (DataIntegrityViolationException ex) {
            throw MatrixException.badRequest("M_USER_IN_USE", "Username already exists: {0}", username);
        }

        metrics.recordRegistration("admin");
        auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_USER_CREATE", "USER", userId,
                "SUCCESS", Map.of("role", role, "department", department));
        return Map.of("user_id", userId, "username", username, "display_name", displayName, "role", role);
    }

    @Transactional
    public Map<String, Object> adminUpdateUser(AuthContext ctx, String targetUserId, JsonNode body) {
        requireAdmin(ctx);
        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Invalid update payload");
        }
        String normalized = idUtil.normalizeUserId(targetUserId);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT display_name, department, role, disabled FROM im_users WHERE user_id = ?",
                normalized
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("User not found: {0}", normalized);
        }

        Map<String, Object> cur = rows.getFirst();
        String displayName = body.has("display_name") ? body.path("display_name").asString("") : (String) cur.get("display_name");
        String department = body.has("department") ? body.path("department").asString("") : (String) cur.get("department");
        String role = body.has("role") ? body.path("role").asString("USER").trim().toUpperCase(Locale.ROOT) : (String) cur.get("role");
        boolean disabled = body.has("disabled") ? body.path("disabled").asBoolean(false) : Boolean.TRUE.equals(cur.get("disabled"));

        if (!VALID_ROLES.contains(role)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Invalid role: {0}", role);
        }
        if (ctx.userId().equals(normalized) && (disabled || !"ADMIN".equals(role))) {
            throw MatrixException.forbidden("Admin cannot disable or demote themselves");
        }

        jdbc.update("""
                UPDATE im_users
                SET display_name = ?, department = ?, role = ?, disabled = ?
                WHERE user_id = ?
                """, displayName, (department != null && !department.isBlank()) ? department : null, role, disabled, normalized);

        if (disabled) {
            revokeAllDevices(normalized);
        }

        auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_USER_UPDATE", "USER", normalized,
                "SUCCESS", Map.of("role", role, "disabled", disabled));
        return Map.of("user_id", normalized, "display_name", displayName, "role", role, "disabled", disabled);
    }

    @Transactional
    public void adminResetPassword(AuthContext ctx, String targetUserId, JsonNode body) {
        requireAdmin(ctx);
        if (body == null || !body.isObject()) {
            throw MatrixException.badRequest("M_BAD_JSON", "Missing request body");
        }
        String normalized = idUtil.normalizeUserId(targetUserId);
        String newPassword = body.path("new_password").asString("");
        validatePasswordPolicy(newPassword);

        int updated = jdbc.update(
                "UPDATE im_users SET password_hash = ?, password_updated_at = ? WHERE user_id = ?",
                passwordEncoder.encode(newPassword), System.currentTimeMillis(), normalized
        );
        if (updated == 0) {
            throw MatrixException.notFound("User not found: {0}", normalized);
        }

        boolean logoutDevices = body.path("logout_devices").asBoolean(true);
        if (logoutDevices) {
            revokeAllDevices(normalized);
        }
        rateLimiter.clearLoginFailures(normalized);

        auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_PASSWORD_RESET", "USER", normalized,
                "SUCCESS", Map.of("logout_devices", logoutDevices));
    }

    public void adminUnlockUser(AuthContext ctx, String targetUserId) {
        requireAdmin(ctx);
        String normalized = idUtil.normalizeUserId(targetUserId);
        rateLimiter.clearLoginFailures(normalized);
        auditService.record(ctx.userId(), ctx.deviceId(), "ADMIN_USER_UNLOCK", "USER", normalized, "SUCCESS", Map.of());
    }

    private long queryCount(String sql, Object... args) {
        Long v = jdbc.queryForObject(sql, Long.class, args);
        return v == null ? 0L : v;
    }

    // ==================== Profile, Directory, Devices, Account Data, Filters ====================

    public Map<String, Object> getProfile(String userId) {
        String normalized = idUtil.normalizeUserId(userId);
        List<Map<String, Object>> rows = jdbc.query(
                "SELECT display_name, avatar_url FROM im_users WHERE user_id = ?",
                (rs, rn) -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("displayname", rs.getString("display_name"));
                    if (rs.getString("avatar_url") != null) {
                        m.put("avatar_url", rs.getString("avatar_url"));
                    }
                    return m;
                },
                normalized
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("User not found: {0}", normalized);
        }
        return rows.getFirst();
    }

    public String getDisplayName(String userId) {
        List<String> list = jdbc.query(
                "SELECT display_name FROM im_users WHERE user_id = ?",
                (rs, rn) -> rs.getString("display_name"),
                userId
        );
        return list.isEmpty() ? userId : list.getFirst();
    }

    @Transactional
    public void updateDisplayName(AuthContext ctx, String targetUserId, String displayName) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot change another user's displayname");
        }
        jdbc.update("UPDATE im_users SET display_name = ? WHERE user_id = ?", displayName, normalized);
    }

    @Transactional
    public void updateAvatarUrl(AuthContext ctx, String targetUserId, String avatarUrl) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot change another user's avatar_url");
        }
        String val = (avatarUrl == null || avatarUrl.isBlank()) ? null : avatarUrl.trim();
        jdbc.update("UPDATE im_users SET avatar_url = ? WHERE user_id = ?", val, normalized);
    }

    @Transactional
    public void updateDeviceDisplayName(AuthContext ctx, String deviceId, String displayName) {
        int updated = jdbc.update(
                "UPDATE im_devices SET display_name = ? WHERE user_id = ? AND device_id = ?",
                displayName, ctx.userId(), deviceId
        );
        if (updated == 0) {
            throw MatrixException.notFound("Device not found: {0}", deviceId);
        }
    }

    public Map<String, Object> searchUsers(String term, int limit) {
        String like = "%" + (term == null ? "" : term.trim().toLowerCase()) + "%";
        int safeLimit = Math.min(Math.max(limit, 1), 500);
        List<Map<String, Object>> results = jdbc.query("""
                SELECT user_id, display_name, avatar_url, department
                FROM im_users
                WHERE disabled = FALSE
                  AND (LOWER(user_id) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(COALESCE(department, '')) LIKE ?)
                ORDER BY COALESCE(department, 'zzz') ASC, username ASC
                LIMIT ?
                """,
                (rs, rn) -> {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("user_id", rs.getString("user_id"));
                    item.put("display_name", rs.getString("display_name"));
                    item.put("avatar_url", rs.getString("avatar_url"));
                    item.put("department", rs.getString("department"));
                    return item;
                },
                like, like, like, safeLimit
        );
        return Map.of("results", results, "limited", false);
    }

    public Map<String, Object> listDevices(AuthContext ctx) {
        List<Map<String, Object>> devices = jdbc.query("""
                SELECT device_id, display_name, last_seen_ts
                FROM im_devices
                WHERE user_id = ?
                ORDER BY last_seen_ts DESC
                """,
                (rs, rn) -> {
                    Map<String, Object> d = new LinkedHashMap<>();
                    d.put("device_id", rs.getString("device_id"));
                    d.put("display_name", rs.getString("display_name"));
                    d.put("last_seen_ts", rs.getLong("last_seen_ts"));
                    return d;
                },
                ctx.userId()
        );
        return Map.of("devices", devices);
    }

    @Transactional
    public void deleteDevice(AuthContext ctx, String deviceId) {
        jdbc.update("DELETE FROM im_access_tokens WHERE user_id = ? AND device_id = ?", ctx.userId(), deviceId);
        jdbc.update("DELETE FROM im_one_time_keys WHERE user_id = ? AND device_id = ?", ctx.userId(), deviceId);
        jdbc.update("DELETE FROM im_fallback_keys WHERE user_id = ? AND device_id = ?", ctx.userId(), deviceId);
        jdbc.update("DELETE FROM im_to_device_messages WHERE target_user_id = ? AND target_device_id = ?", ctx.userId(), deviceId);
        jdbc.update("DELETE FROM im_devices WHERE user_id = ? AND device_id = ?", ctx.userId(), deviceId);

        String cacheKey = ctx.userId() + "|" + deviceId;
        cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey);
        syncNotifier.afterCommit(() -> cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, cacheKey));

        notifyDeviceListChange(ctx.userId());
        if (!deviceId.equals(ctx.deviceId())) {
            auditService.record(ctx.userId(), ctx.deviceId(), "DEVICE_DELETE", "DEVICE", deviceId, "SUCCESS", Map.of());
        }
    }

    public JsonNode getAccountData(AuthContext ctx, String targetUserId, String roomId, String type) {
        if (!ctx.userId().equals(idUtil.normalizeUserId(targetUserId))) {
            throw MatrixException.forbidden("Cannot read another user's account data");
        }
        String rId = roomId == null ? "" : roomId;
        List<String> rows = jdbc.query(
                "SELECT content_json FROM im_account_data WHERE user_id = ? AND room_id = ? AND data_type = ?",
                (rs, rn) -> rs.getString("content_json"),
                ctx.userId(), rId, type
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Account data not found: {0}", type);
        }
        return jsonMapper.readTree(rows.getFirst());
    }

    @Transactional
    public void putAccountData(AuthContext ctx, String targetUserId, String roomId, String type, JsonNode content) {
        if (!ctx.userId().equals(idUtil.normalizeUserId(targetUserId))) {
            throw MatrixException.forbidden("Cannot write another user's account data");
        }
        String rId = roomId == null ? "" : roomId;
        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        String json = jsonMapper.writeValueAsString(content);
        jdbc.update("""
                INSERT INTO im_account_data (user_id, room_id, data_type, content_json, stream_id)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (user_id, room_id, data_type) DO UPDATE
                SET content_json = EXCLUDED.content_json, stream_id = EXCLUDED.stream_id
                """, ctx.userId(), rId, type, json, streamId);
        syncNotifier.notifyUsersAfterCommit(List.of(ctx.userId()));
    }

    public JsonNode getRoomTags(AuthContext ctx, String targetUserId, String roomId) {
        if (!ctx.userId().equals(idUtil.normalizeUserId(targetUserId))) {
            throw MatrixException.forbidden("Cannot read another user's room tags");
        }
        List<String> rows = jdbc.query(
                "SELECT content_json FROM im_account_data WHERE user_id = ? AND room_id = ? AND data_type = 'm.tag'",
                (rs, rn) -> rs.getString("content_json"),
                ctx.userId(), roomId
        );
        if (rows.isEmpty()) {
            ObjectNode root = jsonMapper.createObjectNode();
            root.set("tags", jsonMapper.createObjectNode());
            return root;
        }
        JsonNode existing = jsonMapper.readTree(rows.getFirst());
        if (existing != null && existing.has("tags") && existing.get("tags").isObject()) {
            return existing;
        }
        ObjectNode root = jsonMapper.createObjectNode();
        root.set("tags", jsonMapper.createObjectNode());
        return root;
    }

    @Transactional
    public void putRoomTag(AuthContext ctx, String targetUserId, String roomId, String tag, JsonNode body) {
        if (!ctx.userId().equals(idUtil.normalizeUserId(targetUserId))) {
            throw MatrixException.forbidden("Cannot write another user's room tags");
        }
        if (tag == null || tag.isBlank()) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Tag name must not be blank");
        }
        JsonNode current = getRoomTags(ctx, targetUserId, roomId);
        ObjectNode root = (current instanceof ObjectNode obj) ? obj.deepCopy() : jsonMapper.createObjectNode();
        ObjectNode tags = (root.get("tags") instanceof ObjectNode t) ? t : jsonMapper.createObjectNode();
        tags.set(tag, (body != null && body.isObject()) ? body : jsonMapper.createObjectNode());
        root.set("tags", tags);
        putAccountData(ctx, targetUserId, roomId, "m.tag", root);
    }

    @Transactional
    public void deleteRoomTag(AuthContext ctx, String targetUserId, String roomId, String tag) {
        if (!ctx.userId().equals(idUtil.normalizeUserId(targetUserId))) {
            throw MatrixException.forbidden("Cannot delete another user's room tags");
        }
        if (tag == null || tag.isBlank()) {
            return;
        }
        JsonNode current = getRoomTags(ctx, targetUserId, roomId);
        ObjectNode root = (current instanceof ObjectNode obj) ? obj.deepCopy() : jsonMapper.createObjectNode();
        if (root.get("tags") instanceof ObjectNode tags) {
            tags.remove(tag);
            root.set("tags", tags);
            putAccountData(ctx, targetUserId, roomId, "m.tag", root);
        }
    }

    @Transactional
    public Map<String, Object> createFilter(AuthContext ctx, String targetUserId, JsonNode body) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot create filter for another user");
        }
        String json = (body == null || body.isNull()) ? "{}" : jsonMapper.writeValueAsString(body);
        String filterId = "flt_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        jdbc.update(
                "INSERT INTO im_filters (filter_id, user_id, filter_json, created_at) VALUES (?, ?, ?, ?)",
                filterId, ctx.userId(), json, System.currentTimeMillis()
        );
        return Map.of("filter_id", filterId);
    }

    public JsonNode getFilter(AuthContext ctx, String targetUserId, String filterId) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot read another user's filter");
        }
        List<String> rows = jdbc.query(
                "SELECT filter_json FROM im_filters WHERE user_id = ? AND filter_id = ?",
                (rs, rn) -> rs.getString("filter_json"),
                ctx.userId(), filterId
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Filter not found: {0}", filterId);
        }
        return jsonMapper.readTree(rows.getFirst());
    }

    public JsonNode resolveSyncFilter(String userId, String filterParam) {
        if (filterParam == null || filterParam.isBlank()) {
            return null;
        }
        String trimmed = filterParam.trim();
        if (trimmed.startsWith("{")) {
            try {
                return jsonMapper.readTree(trimmed);
            } catch (Exception e) {
                throw MatrixException.badRequest("M_BAD_JSON", "Invalid inline sync filter JSON");
            }
        }
        List<String> rows = jdbc.query(
                "SELECT filter_json FROM im_filters WHERE user_id = ? AND filter_id = ?",
                (rs, rn) -> rs.getString("filter_json"),
                userId, trimmed
        );
        if (rows.isEmpty()) {
            return null;
        }
        return jsonMapper.readTree(rows.getFirst());
    }

    // ==================== Internal Helpers ====================

    private Map<String, Object> issueSessionForUser(String userId, String deviceId, String deviceName) {
        long now = System.currentTimeMillis();
        long expiresAt = now + props.accessTokenTtlMs();

        jdbc.update("""
                INSERT INTO im_devices (user_id, device_id, display_name, last_seen_ts, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (user_id, device_id) DO UPDATE
                SET display_name = COALESCE(EXCLUDED.display_name, im_devices.display_name),
                    last_seen_ts = EXCLUDED.last_seen_ts
                """, userId, deviceId, deviceName, now, now);

        String token = idUtil.newAccessToken();
        jdbc.update(
                "INSERT INTO im_access_tokens (token, user_id, device_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
                token, userId, deviceId, now, expiresAt
        );

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("user_id", userId);
        resp.put("access_token", token);
        resp.put("device_id", deviceId);
        resp.put("home_server", idUtil.serverName());
        return resp;
    }

    private void revokeAllDevices(String userId) {
        List<String> devIds = jdbc.query(
                "SELECT device_id FROM im_devices WHERE user_id = ?",
                (rs, rn) -> rs.getString("device_id"),
                userId
        );
        jdbc.update("DELETE FROM im_access_tokens WHERE user_id = ?", userId);
        jdbc.update("DELETE FROM im_one_time_keys WHERE user_id = ?", userId);
        jdbc.update("DELETE FROM im_fallback_keys WHERE user_id = ?", userId);
        jdbc.update("DELETE FROM im_to_device_messages WHERE target_user_id = ?", userId);
        jdbc.update("DELETE FROM im_devices WHERE user_id = ?", userId);
        for (String d : devIds) {
            String key = userId + "|" + d;
            cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, key);
            syncNotifier.afterCommit(() -> cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, key));
        }
        if (!devIds.isEmpty()) {
            notifyDeviceListChange(userId);
        }
    }

    private void revokeAllOtherDevices(String userId, String keepDeviceId) {
        List<String> devIds = jdbc.query(
                "SELECT device_id FROM im_devices WHERE user_id = ? AND device_id <> ?",
                (rs, rn) -> rs.getString("device_id"),
                userId, keepDeviceId
        );
        jdbc.update("DELETE FROM im_access_tokens WHERE user_id = ? AND device_id <> ?", userId, keepDeviceId);
        jdbc.update("DELETE FROM im_one_time_keys WHERE user_id = ? AND device_id <> ?", userId, keepDeviceId);
        jdbc.update("DELETE FROM im_fallback_keys WHERE user_id = ? AND device_id <> ?", userId, keepDeviceId);
        jdbc.update("DELETE FROM im_to_device_messages WHERE target_user_id = ? AND target_device_id <> ?", userId, keepDeviceId);
        jdbc.update("DELETE FROM im_devices WHERE user_id = ? AND device_id <> ?", userId, keepDeviceId);
        for (String d : devIds) {
            String key = userId + "|" + d;
            cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, key);
            syncNotifier.afterCommit(() -> cluster.removeKey(HazelcastConfig.MAP_KEY_COUNTS, key));
        }
        if (!devIds.isEmpty()) {
            notifyDeviceListChange(userId);
        }
    }

    private void notifyDeviceListChange(String userId) {
        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        jdbc.update("INSERT INTO im_device_list_changes (stream_id, user_id, created_at) VALUES (?, ?, ?)",
                streamId, userId, System.currentTimeMillis());

        List<String> peers = jdbc.query("""
                SELECT DISTINCT rm2.user_id
                FROM im_room_members rm1
                JOIN im_room_members rm2 ON rm1.room_id = rm2.room_id
                WHERE rm1.user_id = ? AND rm1.membership = 'join' AND rm2.membership = 'join'
                """, (rs, rn) -> rs.getString("user_id"), userId);
        Set<String> notifySet = new HashSet<>(peers);
        notifySet.add(userId);
        syncNotifier.notifyUsersAfterCommit(notifySet);
    }

    private String sanitizeLocalpart(String raw) {
        if (raw == null || raw.isBlank()) {
            throw MatrixException.badRequest("M_INVALID_USERNAME", "Username cannot be empty");
        }
        String clean = raw.trim().toLowerCase(Locale.ROOT);
        if (clean.startsWith("@")) {
            int colon = clean.indexOf(':');
            clean = colon > 0 ? clean.substring(1, colon) : clean.substring(1);
        }
        if (!USERNAME_PATTERN.matcher(clean).matches()) {
            throw MatrixException.badRequest("M_INVALID_USERNAME",
                    "Username must be 3-64 characters using lowercase letters, digits, or . _ = -");
        }
        return clean;
    }

    private void validatePasswordPolicy(String password) {
        int minLen = props.security().passwordMinLength();
        if (password == null || password.length() < minLen) {
            throw MatrixException.badRequest("M_WEAK_PASSWORD",
                    "Password must be at least {0} characters long", minLen);
        }
    }
}
