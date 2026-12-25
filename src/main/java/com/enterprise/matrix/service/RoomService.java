package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixException;
import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.util.*;

@Service
public class RoomService {

    public static final String EVENT_COLUMNS =
            "stream_id, event_id, room_id, sender, event_type, state_key, content_json, origin_server_ts, txn_id, redacts, redacted_by_json";

    private static final Set<String> UNREDACTABLE_STATE_TYPES = Set.of("m.room.create", "m.room.encryption");

    private static final int SQL_IN_CHUNK_SIZE = 500;

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate namedJdbc;
    private final MatrixIdUtil idUtil;
    private final JsonMapper jsonMapper;
    private final AuthService authService;
    private final KeyService keyService;
    private final SyncNotifier syncNotifier;
    private final RoomStateCache roomStateCache;
    private final AuditService auditService;
    private final MatrixMetrics metrics;
    private final MatrixProperties props;
    private final TransactionTemplate txTemplate;

    public RoomService(
            JdbcTemplate jdbc,
            NamedParameterJdbcTemplate namedJdbc,
            MatrixIdUtil idUtil,
            JsonMapper jsonMapper,
            AuthService authService,
            KeyService keyService,
            SyncNotifier syncNotifier,
            RoomStateCache roomStateCache,
            AuditService auditService,
            MatrixMetrics metrics,
            MatrixProperties props,
            PlatformTransactionManager transactionManager
    ) {
        this.jdbc = jdbc;
        this.namedJdbc = namedJdbc;
        this.idUtil = idUtil;
        this.jsonMapper = jsonMapper;
        this.authService = authService;
        this.keyService = keyService;
        this.syncNotifier = syncNotifier;
        this.roomStateCache = roomStateCache;
        this.auditService = auditService;
        this.metrics = metrics;
        this.props = props;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * 创建房间（1v1 单聊通过 im_rooms.dm_pair_key 唯一约束 + 异常捕获保证幂等，100% 数据库无关）。
     * 注意：此方法不标注 @Transactional，由 txTemplate 独立控制写入事务，
     * 避免 PostgreSQL 等数据库在唯一键冲突后将外层事务标记为 aborted 导致后续查询失败。
     */
    public Map<String, Object> createRoom(AuthContext ctx, JsonNode body) {
        String creator = ctx.userId();
        boolean isDirect = body.path("is_direct").asBoolean(false);

        List<String> invitees = new ArrayList<>();
        if (body.has("invite") && body.get("invite").isArray()) {
            Set<String> seen = new LinkedHashSet<>();
            for (JsonNode inv : body.get("invite")) {
                String targetUser = idUtil.normalizeUserId(inv.asString());
                if (!targetUser.isBlank() && !targetUser.equals(creator) && seen.add(targetUser)) {
                    invitees.add(targetUser);
                }
            }
        }

        String dmPairKey = (isDirect && invitees.size() == 1)
                ? buildDmPairKey(creator, invitees.getFirst())
                : null;

        // 1. 快速路径：单聊先查已有房间，避免正常场景下产生无谓的唯一键冲突
        if (dmPairKey != null) {
            String existingRoomId = resolveExistingDirectRoom(ctx, dmPairKey);
            if (existingRoomId != null) {
                return Map.of("room_id", existingRoomId);
            }
        }

        // 2. 乐观写入：在独立事务内插入房间，并发场景下由数据库唯一约束兜底
        try {
            Map<String, Object> created = txTemplate.execute(
                    status -> doCreateRoomInTx(creator, isDirect, dmPairKey, invitees, body)
            );
            return created != null ? created : Map.of();
        } catch (DataIntegrityViolationException ex) {
            if (dmPairKey != null) {
                String existingRoomId = resolveExistingDirectRoom(ctx, dmPairKey);
                if (existingRoomId != null) {
                    return Map.of("room_id", existingRoomId);
                }
            }
            throw ex;
        }
    }

    private Map<String, Object> doCreateRoomInTx(
            String creator,
            boolean isDirect,
            String dmPairKey,
            List<String> invitees,
            JsonNode body
    ) {
        String roomId = idUtil.newRoomId();
        long now = System.currentTimeMillis();

        jdbc.update(
                "INSERT INTO im_rooms (room_id, creator, is_direct, dm_pair_key, created_at) VALUES (?, ?, ?, ?, ?)",
                roomId, creator, isDirect, dmPairKey, now
        );

        // 1. m.room.create
        ObjectNode createContent = jsonMapper.createObjectNode();
        createContent.put("creator", creator);
        createContent.put("room_version", "11");
        insertEvent(roomId, creator, "m.room.create", "", createContent, null);

        // 2. Creator m.room.member (join)
        ObjectNode creatorMember = jsonMapper.createObjectNode();
        creatorMember.put("membership", "join");
        creatorMember.put("displayname", authService.getDisplayName(creator));
        long joinStream = insertEvent(roomId, creator, "m.room.member", creator, creatorMember, null);
        upsertMembership(roomId, creator, "join", joinStream);

        // 3. m.room.power_levels
        ObjectNode pl = jsonMapper.createObjectNode();
        ObjectNode usersPl = pl.putObject("users");
        usersPl.put(creator, 100);
        pl.put("users_default", 0);
        pl.put("events_default", 0);
        pl.put("state_default", 50);
        pl.put("ban", 50);
        pl.put("kick", 50);
        pl.put("invite", 0);
        insertEvent(roomId, creator, "m.room.power_levels", "", pl, null);

        // 4. m.room.join_rules & m.room.history_visibility
        ObjectNode joinRules = jsonMapper.createObjectNode();
        joinRules.put("join_rule", "invite");
        insertEvent(roomId, creator, "m.room.join_rules", "", joinRules, null);

        ObjectNode histVis = jsonMapper.createObjectNode();
        histVis.put("history_visibility", "shared");
        insertEvent(roomId, creator, "m.room.history_visibility", "", histVis, null);

        // 5. Optional room name / topic
        if (body.has("name") && !body.get("name").asString("").isBlank()) {
            ObjectNode nameContent = jsonMapper.createObjectNode();
            nameContent.put("name", body.get("name").asString());
            insertEvent(roomId, creator, "m.room.name", "", nameContent, null);
        }
        if (body.has("topic") && !body.get("topic").asString("").isBlank()) {
            ObjectNode topicContent = jsonMapper.createObjectNode();
            topicContent.put("topic", body.get("topic").asString());
            insertEvent(roomId, creator, "m.room.topic", "", topicContent, null);
        }

        // 6. initial_state (e.g. m.room.encryption from matrix-js-sdk)
        if (body.has("initial_state") && body.get("initial_state").isArray()) {
            for (JsonNode st : body.get("initial_state")) {
                String stType = st.path("type").asString("");
                String stKey = st.path("state_key").asString("");
                JsonNode stContent = st.path("content");
                if (!stType.isBlank() && stContent.isObject()) {
                    insertEvent(roomId, creator, stType, stKey, stContent, null);
                }
            }
        }

        // 7. Invites (auto-join 1v1 DM when matrix.dm-auto-join=true, or group when matrix.group-auto-join=true)
        boolean isDmRoom = dmPairKey != null;
        boolean shouldAutoJoin = isDmRoom ? props.dmAutoJoin() : props.groupAutoJoin();
        Set<String> affectedUsers = new HashSet<>();
        affectedUsers.add(creator);
        for (String targetUser : invitees) {
            TargetAccountState targetState = getTargetAccountState(targetUser);
            if (targetState == TargetAccountState.DISABLED) {
                if (isDmRoom) {
                    throw MatrixException.forbidden("Target user is deactivated: " + targetUser);
                }
                // In group creation, silently skip deactivated accounts so valid colleagues can still form the group
                continue;
            }
            String targetDisplayName = authService.getDisplayName(targetUser);
            ObjectNode invContent = jsonMapper.createObjectNode();
            invContent.put("membership", "invite");
            invContent.put("displayname", targetDisplayName);
            if (isDirect) invContent.put("is_direct", true);
            long invStream = insertEvent(roomId, creator, "m.room.member", targetUser, invContent, null);

            if (shouldAutoJoin && targetState == TargetAccountState.ACTIVE) {
                ObjectNode joinContent = jsonMapper.createObjectNode();
                joinContent.put("membership", "join");
                joinContent.put("displayname", targetDisplayName);
                long targetJoinStream = insertEvent(roomId, targetUser, "m.room.member", targetUser, joinContent, null);
                upsertMembership(roomId, targetUser, "join", targetJoinStream);
                if (isDmRoom) {
                    appendDirectRoomAccountData(targetUser, creator, roomId);
                }
                keyService.recordDeviceListChange(targetUser);
            } else {
                upsertMembership(roomId, targetUser, "invite", invStream);
            }
            affectedUsers.add(targetUser);
        }

        syncNotifier.notifyUsersAfterCommit(affectedUsers);
        return Map.of("room_id", roomId);
    }

    private enum TargetAccountState { ACTIVE, DISABLED, NOT_FOUND }

    private TargetAccountState getTargetAccountState(String targetUser) {
        List<Boolean> rows = jdbc.query(
                "SELECT disabled FROM im_users WHERE user_id = ?",
                (rs, rn) -> rs.getBoolean("disabled"),
                targetUser
        );
        if (rows.isEmpty()) {
            return TargetAccountState.NOT_FOUND;
        }
        return Boolean.TRUE.equals(rows.getFirst()) ? TargetAccountState.DISABLED : TargetAccountState.ACTIVE;
    }

    private boolean isDirectRoom(String roomId) {
        List<Boolean> rows = jdbc.query(
                "SELECT is_direct FROM im_rooms WHERE room_id = ?",
                (rs, rn) -> rs.getBoolean("is_direct"),
                roomId
        );
        return !rows.isEmpty() && Boolean.TRUE.equals(rows.getFirst());
    }

    /**
     * Appends the newly auto-joined 1v1 DM room into targetUser's global m.direct account_data
     * so standard clients (Cinny / Element Web) immediately classify it under Direct Messages.
     */
    private void appendDirectRoomAccountData(String userId, String peerUserId, String roomId) {
        List<String> rows = jdbc.query(
                "SELECT content_json FROM im_account_data WHERE user_id = ? AND room_id = '' AND data_type = 'm.direct'",
                (rs, rn) -> rs.getString("content_json"),
                userId
        );
        ObjectNode root;
        if (!rows.isEmpty() && rows.getFirst() != null && !rows.getFirst().isBlank()) {
            JsonNode parsed = jsonMapper.readTree(rows.getFirst());
            root = parsed.isObject() ? (ObjectNode) parsed : jsonMapper.createObjectNode();
        } else {
            root = jsonMapper.createObjectNode();
        }

        ArrayNode roomIds;
        JsonNode existingArr = root.get(peerUserId);
        if (existingArr != null && existingArr.isArray()) {
            roomIds = (ArrayNode) existingArr;
        } else {
            roomIds = root.putArray(peerUserId);
        }

        boolean alreadyPresent = false;
        for (JsonNode item : roomIds) {
            if (roomId.equals(item.asString(""))) {
                alreadyPresent = true;
                break;
            }
        }
        if (!alreadyPresent) {
            roomIds.add(roomId);
        }

        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        String json = jsonMapper.writeValueAsString(root);
        int updated = jdbc.update("""
                UPDATE im_account_data
                SET content_json = ?, stream_id = ?
                WHERE user_id = ? AND room_id = '' AND data_type = 'm.direct'
                """, json, streamId, userId);
        if (updated == 0) {
            jdbc.update("""
                    INSERT INTO im_account_data (user_id, room_id, data_type, content_json, stream_id)
                    VALUES (?, '', 'm.direct', ?, ?)
                    """, userId, json, streamId);
        }
    }

    /**
     * 在新事务中查找已有单聊；若当前请求者在该房间处于 invite 状态（例如对方先发起单聊），
     * 自动将其状态流转为 join 并通知 /sync，确保客户端收到 createRoom 返回值时已处于加入状态。
     */
    private String resolveExistingDirectRoom(AuthContext ctx, String dmPairKey) {
        return txTemplate.execute(status -> {
            List<String> rooms = jdbc.query(
                    "SELECT room_id FROM im_rooms WHERE dm_pair_key = ?",
                    (rs, rn) -> rs.getString("room_id"),
                    dmPairKey
            );
            if (rooms.isEmpty()) {
                return null;
            }
            String existingRoomId = rooms.getFirst();
            List<String> myMemberships = jdbc.query(
                    "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                    (rs, rn) -> rs.getString("membership"),
                    existingRoomId, ctx.userId()
            );
            if (!myMemberships.isEmpty() && "invite".equals(myMemberships.getFirst())) {
                ObjectNode content = jsonMapper.createObjectNode();
                content.put("membership", "join");
                content.put("displayname", authService.getDisplayName(ctx.userId()));
                long streamId = insertEvent(existingRoomId, ctx.userId(), "m.room.member", ctx.userId(), content, null);
                upsertMembership(existingRoomId, ctx.userId(), "join", streamId);
                keyService.recordDeviceListChange(ctx.userId());
                syncNotifier.notifyUsersAfterCommit(getRoomAffectedUsers(existingRoomId));
            }
            return existingRoomId;
        });
    }

    private String buildDmPairKey(String userA, String userB) {
        return userA.compareTo(userB) <= 0 ? userA + "|" + userB : userB + "|" + userA;
    }

    @Transactional
    public Map<String, Object> joinRoom(AuthContext ctx, String roomId) {
        ensureRoomExists(roomId);
        String joinRule = getLatestStateContent(roomId, "m.room.join_rules", "")
                .map(node -> node.path("join_rule").asString("invite"))
                .orElse("invite");
        if (!"public".equals(joinRule)) {
            List<String> m = jdbc.query(
                    "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                    (rsRow, rn) -> rsRow.getString("membership"),
                    roomId, ctx.userId()
            );
            if (m.isEmpty() || (!"invite".equals(m.getFirst()) && !"join".equals(m.getFirst()))) {
                throw MatrixException.forbidden("You are not invited to this room");
            }
        }

        ObjectNode content = jsonMapper.createObjectNode();
        content.put("membership", "join");
        content.put("displayname", authService.getDisplayName(ctx.userId()));
        long streamId = insertEvent(roomId, ctx.userId(), "m.room.member", ctx.userId(), content, null);
        upsertMembership(roomId, ctx.userId(), "join", streamId);

        // Notify room members so matrix-js-sdk refreshes device lists and shares Megolm keys
        keyService.recordDeviceListChange(ctx.userId());
        syncNotifier.notifyUsersAfterCommit(getRoomAffectedUsers(roomId));
        return Map.of("room_id", roomId);
    }

    @Transactional
    public void inviteUser(AuthContext ctx, String roomId, String targetUserId) {
        ensureJoined(roomId, ctx.userId());
        String target = idUtil.normalizeUserId(targetUserId);
        if (target.isBlank() || target.equals(ctx.userId())) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Invalid invite target");
        }

        Optional<JsonNode> plOpt = getLatestStateContent(roomId, "m.room.power_levels", "");
        int actorLevel = getUserPowerLevel(plOpt, roomId, ctx.userId());
        int inviteRequired = getThresholdPowerLevel(plOpt, "invite", 0);
        if (actorLevel < inviteRequired) {
            throw MatrixException.forbidden("Insufficient power level (" + actorLevel + " < " + inviteRequired + ") to invite users");
        }

        List<String> targetMem = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rsRow, rn) -> rsRow.getString("membership"),
                roomId, target
        );
        if (!targetMem.isEmpty()) {
            String current = targetMem.getFirst();
            if ("join".equals(current)) {
                throw MatrixException.forbidden("User is already in the room");
            }
            if ("ban".equals(current)) {
                throw MatrixException.forbidden("User is banned from the room");
            }
        }

        TargetAccountState targetState = getTargetAccountState(target);
        if (targetState == TargetAccountState.DISABLED) {
            throw MatrixException.forbidden("Target user is deactivated: " + target);
        }

        boolean isDmRoom = isDirectRoom(roomId);
        boolean shouldAutoJoin = isDmRoom ? props.dmAutoJoin() : props.groupAutoJoin();
        String targetDisplayName = authService.getDisplayName(target);

        ObjectNode invContent = jsonMapper.createObjectNode();
        invContent.put("membership", "invite");
        invContent.put("displayname", targetDisplayName);
        if (isDmRoom) invContent.put("is_direct", true);
        long invStreamId = insertEvent(roomId, ctx.userId(), "m.room.member", target, invContent, null);

        if (shouldAutoJoin && targetState == TargetAccountState.ACTIVE) {
            ObjectNode joinContent = jsonMapper.createObjectNode();
            joinContent.put("membership", "join");
            joinContent.put("displayname", targetDisplayName);
            long joinStreamId = insertEvent(roomId, target, "m.room.member", target, joinContent, null);
            upsertMembership(roomId, target, "join", joinStreamId);
            if (isDmRoom) {
                appendDirectRoomAccountData(target, ctx.userId(), roomId);
            }
            keyService.recordDeviceListChange(target);
        } else {
            upsertMembership(roomId, target, "invite", invStreamId);
        }

        Set<String> notify = new HashSet<>(getRoomAffectedUsers(roomId));
        notify.add(target);
        syncNotifier.notifyUsersAfterCommit(notify);
    }

    @Transactional
    public void leaveRoom(AuthContext ctx, String roomId) {
        ensureRoomExists(roomId);
        ensureJoinedOrInvited(roomId, ctx.userId());
        Set<String> notify = new HashSet<>(getRoomAffectedUsers(roomId));
        ObjectNode content = jsonMapper.createObjectNode();
        content.put("membership", "leave");
        content.put("displayname", authService.getDisplayName(ctx.userId()));
        long streamId = insertEvent(roomId, ctx.userId(), "m.room.member", ctx.userId(), content, null);
        upsertMembership(roomId, ctx.userId(), "leave", streamId);
        jdbc.update("UPDATE im_rooms SET dm_pair_key = NULL WHERE room_id = ? AND is_direct = TRUE AND dm_pair_key IS NOT NULL", roomId);
        notify.add(ctx.userId());
        syncNotifier.notifyUsersAfterCommit(notify);
    }

    @Transactional
    public void kickUser(AuthContext ctx, String roomId, String targetUserId, String reason) {
        ensureJoined(roomId, ctx.userId());
        String target = idUtil.normalizeUserId(targetUserId);
        if (target.isBlank()) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Missing target user_id");
        }

        List<String> targetMem = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rsRow, rn) -> rsRow.getString("membership"),
                roomId, target
        );
        if (targetMem.isEmpty() || (!"join".equals(targetMem.getFirst()) && !"invite".equals(targetMem.getFirst()))) {
            throw MatrixException.forbidden("Target user is not in this room");
        }

        if (!ctx.userId().equals(target)) {
            Optional<JsonNode> plOpt = getLatestStateContent(roomId, "m.room.power_levels", "");
            int actorLevel = getUserPowerLevel(plOpt, roomId, ctx.userId());
            int targetLevel = getUserPowerLevel(plOpt, roomId, target);
            int kickRequired = getThresholdPowerLevel(plOpt, "kick", 50);
            if (actorLevel < kickRequired) {
                throw MatrixException.forbidden("Insufficient power level (" + actorLevel + " < " + kickRequired + ") to kick users");
            }
            if (actorLevel <= targetLevel) {
                throw MatrixException.forbidden("Cannot kick a user with equal or higher power level");
            }
        }

        Set<String> notify = new HashSet<>(getRoomAffectedUsers(roomId));
        ObjectNode content = jsonMapper.createObjectNode();
        content.put("membership", "leave");
        content.put("displayname", authService.getDisplayName(target));
        if (reason != null && !reason.isBlank()) {
            content.put("reason", reason);
        }
        long streamId = insertEvent(roomId, ctx.userId(), "m.room.member", target, content, null);
        upsertMembership(roomId, target, "leave", streamId);
        jdbc.update("UPDATE im_rooms SET dm_pair_key = NULL WHERE room_id = ? AND is_direct = TRUE AND dm_pair_key IS NOT NULL", roomId);
        notify.add(target);
        syncNotifier.notifyUsersAfterCommit(notify);
        auditService.record(ctx.userId(), ctx.deviceId(), "ROOM_KICK", "ROOM", roomId, "SUCCESS",
                Map.of("target_user", target));
    }

    @Transactional
    public Map<String, Object> sendMessageEvent(
            AuthContext ctx, String roomId, String eventType, String txnId, JsonNode content
    ) {
        ensureJoined(roomId, ctx.userId());
        if ("m.room.redaction".equals(eventType)) {
            throw MatrixException.forbidden("Use /rooms/{roomId}/redact/{eventId}/{txnId} to redact events");
        }
        // Idempotent by (room_id, sender, txn_id)
        if (txnId != null && !txnId.isBlank()) {
            List<String> existing = jdbc.query(
                    "SELECT event_id FROM im_events WHERE room_id = ? AND sender = ? AND txn_id = ? LIMIT 1",
                    (rs, rn) -> rs.getString("event_id"),
                    roomId, ctx.userId(), txnId
            );
            if (!existing.isEmpty()) {
                return Map.of("event_id", existing.getFirst());
            }
        }
        String eventId = insertEventReturnId(roomId, ctx.userId(), eventType, null, content, txnId);
        metrics.recordRoomEventSent(eventType);
        syncNotifier.notifyUsersAfterCommit(getRoomAffectedUsers(roomId));
        return Map.of("event_id", eventId);
    }

    @Transactional
    public Map<String, Object> sendStateEvent(
            AuthContext ctx, String roomId, String eventType, String stateKey, JsonNode content
    ) {
        ensureJoined(roomId, ctx.userId());
        String sk = stateKey == null ? "" : stateKey;
        ensureStateEventPowerLevel(roomId, ctx.userId(), eventType, content);

        if ("m.room.encryption".equals(eventType) && getLatestStateContent(roomId, "m.room.encryption", "").isPresent()) {
            throw MatrixException.forbidden("Cannot modify or disable room encryption once enabled");
        }

        String eventId = insertEventReturnId(roomId, ctx.userId(), eventType, sk, content, null);
        if ("m.room.power_levels".equals(eventType) || "m.room.join_rules".equals(eventType) || "m.room.encryption".equals(eventType)) {
            auditService.record(ctx.userId(), ctx.deviceId(), "ROOM_STATE_UPDATE", "ROOM", roomId, "SUCCESS",
                    Map.of("event_type", eventType, "event_id", eventId));
        }
        syncNotifier.notifyUsersAfterCommit(getRoomAffectedUsers(roomId));
        return Map.of("event_id", eventId);
    }

    public List<Map<String, Object>> getCurrentRoomState(AuthContext ctx, String roomId) {
        ensureJoined(roomId, ctx.userId());
        return getCurrentRoomState(roomId);
    }

    public List<Map<String, Object>> getCurrentRoomState(String roomId) {
        return roomStateCache.getRoomState(roomId, this::loadCurrentRoomStatesFromDbBatch);
    }

    public Map<String, List<Map<String, Object>>> getCurrentRoomStatesBatch(Collection<String> roomIds) {
        return roomStateCache.getRoomStatesBatch(roomIds, this::loadCurrentRoomStatesFromDbBatch);
    }

    /**
     * Loads current room state for multiple rooms in a single ANSI SQL window-function query
     * (100% database-agnostic: PostgreSQL, MySQL 8+, Oracle, Dameng, Kingbase).
     */
    private Map<String, List<Map<String, Object>>> loadCurrentRoomStatesFromDbBatch(Collection<String> roomIds) {
        Map<String, List<Map<String, Object>>> result = new LinkedHashMap<>();
        if (roomIds == null || roomIds.isEmpty()) {
            return result;
        }
        List<String> idList = new ArrayList<>(new LinkedHashSet<>(roomIds));
        for (int i = 0; i < idList.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = idList.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, idList.size()));
            namedJdbc.query(
                    "SELECT " + EVENT_COLUMNS + " FROM (" +
                    "  SELECT " + EVENT_COLUMNS + ", " +
                    "         ROW_NUMBER() OVER (PARTITION BY room_id, event_type, state_key ORDER BY stream_id DESC) AS rn " +
                    "  FROM im_events " +
                    "  WHERE room_id IN (:roomIds) AND state_key IS NOT NULL" +
                    ") ranked WHERE rn = 1 ORDER BY room_id ASC, stream_id ASC",
                    Map.of("roomIds", chunk),
                    rs -> {
                        String rid = rs.getString("room_id");
                        result.computeIfAbsent(rid, k -> new ArrayList<>()).add(mapEventRow(rs, null, true));
                    }
            );
        }
        return result;
    }

    public Map<String, Object> getRoomMembers(AuthContext ctx, String roomId, String membership, String notMembership) {
        ensureRoomExists(roomId);
        ensureJoinedOrInvited(roomId, ctx.userId());
        List<Map<String, Object>> allMemberState = getCurrentRoomState(roomId).stream()
                .filter(ev -> "m.room.member".equals(ev.get("type")))
                .toList();
        List<Map<String, Object>> filtered = allMemberState.stream().filter(ev -> {
            JsonNode content = (JsonNode) ev.get("content");
            String m = content.path("membership").asString("");
            if (membership != null && !membership.isBlank() && !membership.equals(m)) return false;
            if (notMembership != null && !notMembership.isBlank() && notMembership.equals(m)) return false;
            return true;
        }).toList();
        return Map.of("chunk", filtered);
    }

    public Map<String, Object> getJoinedMembers(AuthContext ctx, String roomId) {
        ensureJoined(roomId, ctx.userId());
        Map<String, Object> joined = new LinkedHashMap<>();
        jdbc.query("""
                SELECT u.user_id, u.display_name, u.avatar_url
                FROM im_room_members rm
                JOIN im_users u ON rm.user_id = u.user_id
                WHERE rm.room_id = ? AND rm.membership = 'join'
                """,
                rs -> {
                    Map<String, Object> info = new LinkedHashMap<>();
                    info.put("display_name", rs.getString("display_name"));
                    info.put("avatar_url", rs.getString("avatar_url"));
                    joined.put(rs.getString("user_id"), info);
                },
                roomId
        );
        return Map.of("joined", joined);
    }

    public Map<String, Object> getMessages(AuthContext ctx, String roomId, String fromToken, String dir, int limit) {
        ensureRoomExists(roomId);
        ensureJoined(roomId, ctx.userId());
        int safeLimit = Math.min(Math.max(limit, 1), 100);
        boolean backward = !"f".equalsIgnoreCase(dir);
        long fromStream = parseStreamToken(fromToken, backward ? Long.MAX_VALUE : 0L);

        String sql = backward
                ? """
                  SELECT stream_id, event_id, room_id, sender, event_type, state_key, content_json, origin_server_ts, txn_id, redacts, redacted_by_json
                  FROM im_events
                  WHERE room_id = ? AND stream_id < ?
                  ORDER BY stream_id DESC
                  LIMIT ?
                  """
                : """
                  SELECT stream_id, event_id, room_id, sender, event_type, state_key, content_json, origin_server_ts, txn_id, redacts, redacted_by_json
                  FROM im_events
                  WHERE room_id = ? AND stream_id > ?
                  ORDER BY stream_id ASC
                  LIMIT ?
                  """;

        List<Long> streamIds = new ArrayList<>();
        List<Map<String, Object>> chunk = jdbc.query(sql, (rs, rn) -> {
            streamIds.add(rs.getLong("stream_id"));
            return mapEventRow(rs, ctx.userId(), true);
        }, roomId, fromStream, safeLimit);

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("start", fromToken != null ? fromToken : String.valueOf(fromStream));
        resp.put("chunk", chunk);
        if (!streamIds.isEmpty()) {
            resp.put("end", String.valueOf(streamIds.getLast()));
        }
        return resp;
    }

    public Map<String, Object> mapEventRow(java.sql.ResultSet rs, String viewerUserId, boolean includeRoomId) throws java.sql.SQLException {
        Map<String, Object> ev = new LinkedHashMap<>();
        ev.put("event_id", rs.getString("event_id"));
        if (includeRoomId) {
            ev.put("room_id", rs.getString("room_id"));
        }
        String sender = rs.getString("sender");
        ev.put("sender", sender);
        ev.put("type", rs.getString("event_type"));
        ev.put("origin_server_ts", rs.getLong("origin_server_ts"));
        ev.put("content", jsonMapper.readTree(rs.getString("content_json")));
        String stateKey = rs.getString("state_key");
        if (stateKey != null) {
            ev.put("state_key", stateKey);
        }
        String redacts = rs.getString("redacts");
        if (redacts != null && !redacts.isBlank()) {
            ev.put("redacts", redacts);
        }
        Map<String, Object> unsigned = new LinkedHashMap<>();
        String txnId = rs.getString("txn_id");
        if (txnId != null && viewerUserId != null && viewerUserId.equals(sender)) {
            unsigned.put("transaction_id", txnId);
        }
        String redactedByJson = rs.getString("redacted_by_json");
        if (redactedByJson != null && !redactedByJson.isBlank()) {
            unsigned.put("redacted_because", jsonMapper.readTree(redactedByJson));
        }
        if (!unsigned.isEmpty()) {
            ev.put("unsigned", unsigned);
        }
        return ev;
    }

    private long insertEvent(String roomId, String sender, String type, String stateKey, JsonNode content, String txnId) {
        return insertEventInternal(roomId, sender, type, stateKey, content, txnId, null).streamId();
    }

    private String insertEventReturnId(String roomId, String sender, String type, String stateKey, JsonNode content, String txnId) {
        return insertEventInternal(roomId, sender, type, stateKey, content, txnId, null).eventId();
    }

    private InsertedEvent insertEventInternal(
            String roomId, String sender, String type, String stateKey, JsonNode content, String txnId, String redacts
    ) {
        Long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        String eventId = idUtil.newEventId();
        long ts = System.currentTimeMillis();

        String relatesToEventId = null;
        String relType = null;
        if (content != null && content.isObject()) {
            JsonNode relNode = content.path("m.relates_to");
            if (relNode.isObject()) {
                String evRef = relNode.path("event_id").asString("");
                if (!evRef.isBlank()) {
                    relatesToEventId = evRef;
                }
                String rt = relNode.path("rel_type").asString("");
                if (!rt.isBlank()) {
                    relType = rt;
                }
            }
        }

        jdbc.update("""
                INSERT INTO im_events
                    (stream_id, event_id, room_id, sender, event_type, state_key, content_json,
                     origin_server_ts, txn_id, redacts, relates_to_event_id, rel_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                streamId, eventId, roomId, sender, type, stateKey,
                jsonMapper.writeValueAsString(content), ts, txnId, redacts, relatesToEventId, relType
        );
        if (stateKey != null) {
            roomStateCache.evictAfterCommit(roomId);
        }
        return new InsertedEvent(streamId, eventId, ts);
    }

    private record InsertedEvent(long streamId, String eventId, long ts) {}

    private void upsertMembership(String roomId, String userId, String membership, long streamId) {
        boolean resetForgotten = "join".equals(membership) || "invite".equals(membership);
        jdbc.update("""
                INSERT INTO im_room_members (room_id, user_id, membership, updated_stream_id, forgotten)
                VALUES (?, ?, ?, ?, FALSE)
                ON CONFLICT (room_id, user_id) DO UPDATE
                SET membership = EXCLUDED.membership,
                    updated_stream_id = EXCLUDED.updated_stream_id,
                    forgotten = CASE WHEN ? THEN FALSE ELSE im_room_members.forgotten END
                """, roomId, userId, membership, streamId, resetForgotten);
    }

    private List<String> getRoomAffectedUsers(String roomId) {
        return jdbc.query(
                "SELECT user_id FROM im_room_members WHERE room_id = ? AND membership IN ('join', 'invite')",
                (rs, rn) -> rs.getString("user_id"),
                roomId
        );
    }

    private Optional<JsonNode> getLatestStateContent(String roomId, String eventType, String stateKey) {
        String sk = stateKey == null ? "" : stateKey;
        for (Map<String, Object> ev : getCurrentRoomState(roomId)) {
            if (eventType.equals(ev.get("type")) && sk.equals(ev.get("state_key"))) {
                Object content = ev.get("content");
                if (content instanceof JsonNode node) {
                    return Optional.of(node);
                }
            }
        }
        return Optional.empty();
    }

    private int getUserPowerLevel(Optional<JsonNode> plOpt, String roomId, String userId) {
        if (plOpt.isPresent() && plOpt.get().isObject()) {
            JsonNode pl = plOpt.get();
            int usersDefault = pl.path("users_default").asInt(0);
            JsonNode usersNode = pl.path("users");
            return (usersNode.isObject() && usersNode.has(userId))
                    ? usersNode.path(userId).asInt(usersDefault)
                    : usersDefault;
        }
        List<String> creators = jdbc.query(
                "SELECT creator FROM im_rooms WHERE room_id = ?",
                (rsRow, rn) -> rsRow.getString("creator"),
                roomId
        );
        return (!creators.isEmpty() && userId.equals(creators.getFirst())) ? 100 : 0;
    }

    private int getThresholdPowerLevel(Optional<JsonNode> plOpt, String field, int defaultValue) {
        if (plOpt.isPresent() && plOpt.get().isObject() && plOpt.get().has(field)) {
            return plOpt.get().path(field).asInt(defaultValue);
        }
        return defaultValue;
    }

    private void ensureStateEventPowerLevel(String roomId, String userId, String eventType, JsonNode newContent) {
        Optional<JsonNode> plOpt = getLatestStateContent(roomId, "m.room.power_levels", "");
        int userLevel = getUserPowerLevel(plOpt, roomId, userId);
        int stateDefault = getThresholdPowerLevel(plOpt, "state_default", 50);
        int requiredLevel = stateDefault;
        if (plOpt.isPresent() && plOpt.get().isObject()) {
            JsonNode eventsNode = plOpt.get().path("events");
            if (eventsNode.isObject() && eventsNode.has(eventType)) {
                requiredLevel = eventsNode.path(eventType).asInt(stateDefault);
            }
        }

        if (userLevel < requiredLevel) {
            throw MatrixException.forbidden("Insufficient power level (" + userLevel + " < " + requiredLevel + ") for state event: " + eventType);
        }

        // Prevent privilege escalation when updating m.room.power_levels
        if ("m.room.power_levels".equals(eventType) && newContent != null && newContent.isObject()) {
            JsonNode oldPl = plOpt.orElse(null);
            validatePowerLevelsUpdate(userId, userLevel, oldPl, newContent);
        }
    }

    private void ensureRoomExists(String roomId) {
        Integer cnt = jdbc.queryForObject("SELECT COUNT(*) FROM im_rooms WHERE room_id = ?", Integer.class, roomId);
        if (cnt == null || cnt == 0) {
            throw MatrixException.notFound("Room not found: " + roomId);
        }
    }

    static void validatePowerLevelsUpdate(String actorUserId, int actorLevel, JsonNode oldPl, JsonNode newPl) {
        // 1. Validate top-level numeric thresholds (aligned with Matrix spec defaults)
        Map<String, Integer> thresholdDefaults = Map.of(
                "users_default", 0,
                "events_default", 0,
                "invite", 0,
                "state_default", 50,
                "ban", 50,
                "kick", 50,
                "redact", 50
        );
        for (var entry : thresholdDefaults.entrySet()) {
            String field = entry.getKey();
            int defVal = entry.getValue();
            if (newPl.has(field) || (oldPl != null && oldPl.has(field))) {
                int oldVal = (oldPl != null && oldPl.has(field)) ? oldPl.path(field).asInt(defVal) : defVal;
                int newVal = newPl.has(field) ? newPl.path(field).asInt(defVal) : defVal;
                if (oldVal != newVal && (oldVal > actorLevel || newVal > actorLevel)) {
                    throw MatrixException.forbidden("Cannot modify power level threshold '" + field + "' above your own level");
                }
            }
        }

        // 2. Validate notifications.room threshold
        JsonNode oldNotif = oldPl != null ? oldPl.path("notifications") : null;
        JsonNode newNotif = newPl.path("notifications");
        if ((oldNotif != null && oldNotif.has("room")) || newNotif.has("room")) {
            int oldRoomNotif = (oldNotif != null && oldNotif.has("room")) ? oldNotif.path("room").asInt(50) : 50;
            int newRoomNotif = newNotif.has("room") ? newNotif.path("room").asInt(50) : 50;
            if (oldRoomNotif != newRoomNotif && (oldRoomNotif > actorLevel || newRoomNotif > actorLevel)) {
                throw MatrixException.forbidden("Cannot modify notifications.room above your own level");
            }
        }

        // 3. Validate events map thresholds
        JsonNode oldEvents = (oldPl != null && oldPl.path("events").isObject()) ? oldPl.path("events") : null;
        JsonNode newEvents = newPl.path("events").isObject() ? newPl.path("events") : null;
        Set<String> allEventKeys = new HashSet<>();
        if (oldEvents != null) oldEvents.properties().forEach(e -> allEventKeys.add(e.getKey()));
        if (newEvents != null) newEvents.properties().forEach(e -> allEventKeys.add(e.getKey()));
        for (String evKey : allEventKeys) {
            Integer oldVal = (oldEvents != null && oldEvents.has(evKey)) ? oldEvents.path(evKey).asInt(0) : null;
            Integer newVal = (newEvents != null && newEvents.has(evKey)) ? newEvents.path(evKey).asInt(0) : null;
            if (!Objects.equals(oldVal, newVal)) {
                if ((oldVal != null && oldVal > actorLevel) || (newVal != null && newVal > actorLevel)) {
                    throw MatrixException.forbidden("Cannot modify event power level '" + evKey + "' above your own level");
                }
            }
        }

        // 4. Validate users map: cannot raise above actorLevel or modify another user with level >= actorLevel
        JsonNode oldUsers = (oldPl != null && oldPl.path("users").isObject()) ? oldPl.path("users") : null;
        JsonNode newUsers = newPl.path("users").isObject() ? newPl.path("users") : null;
        Set<String> allUserKeys = new HashSet<>();
        if (oldUsers != null) oldUsers.properties().forEach(e -> allUserKeys.add(e.getKey()));
        if (newUsers != null) newUsers.properties().forEach(e -> allUserKeys.add(e.getKey()));
        for (String targetUser : allUserKeys) {
            Integer oldVal = (oldUsers != null && oldUsers.has(targetUser)) ? oldUsers.path(targetUser).asInt(0) : null;
            Integer newVal = (newUsers != null && newUsers.has(targetUser)) ? newUsers.path(targetUser).asInt(0) : null;
            if (!Objects.equals(oldVal, newVal)) {
                if (newVal != null && newVal > actorLevel) {
                    throw MatrixException.forbidden("Cannot assign power level higher than your own");
                }
                if (!actorUserId.equals(targetUser) && oldVal != null && oldVal >= actorLevel) {
                    throw MatrixException.forbidden("Cannot modify power level of a user with equal or higher level");
                }
            }
        }
    }

    private void ensureJoinedOrInvited(String roomId, String userId) {
        List<String> m = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rs, rn) -> rs.getString("membership"),
                roomId, userId
        );
        if (m.isEmpty() || (!"join".equals(m.getFirst()) && !"invite".equals(m.getFirst()))) {
            throw MatrixException.forbidden("User is not a member of room " + roomId);
        }
    }

    private void ensureJoined(String roomId, String userId) {
        List<String> m = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rs, rn) -> rs.getString("membership"),
                roomId, userId
        );
        if (m.isEmpty() || !"join".equals(m.getFirst())) {
            throw MatrixException.forbidden("User is not joined to room " + roomId);
        }
    }

    private long parseStreamToken(String token, long defaultVal) {
        if (token == null || token.isBlank()) return defaultVal;
        try {
            String trimmed = token.trim();
            int idx = trimmed.indexOf('_');
            String numeric = idx > 0 ? trimmed.substring(0, idx) : trimmed;
            return Long.parseLong(numeric);
        } catch (NumberFormatException e) {
            return defaultVal;
        }
    }

    @Transactional
    public Map<String, Object> redactEvent(
            AuthContext ctx, String roomId, String targetEventId, String txnId, JsonNode body
    ) {
        ensureJoined(roomId, ctx.userId());

        if (txnId != null && !txnId.isBlank()) {
            List<String> existing = jdbc.query(
                    "SELECT event_id FROM im_events WHERE room_id = ? AND sender = ? AND txn_id = ? LIMIT 1",
                    (rsRow, rn) -> rsRow.getString("event_id"),
                    roomId, ctx.userId(), txnId
            );
            if (!existing.isEmpty()) {
                return Map.of("event_id", existing.getFirst());
            }
        }

        List<Map<String, Object>> targetRows = jdbc.queryForList("""
                SELECT event_id, sender, event_type, state_key, content_json
                FROM im_events
                WHERE room_id = ? AND event_id = ?
                LIMIT 1
                """, roomId, targetEventId);
        if (targetRows.isEmpty()) {
            throw MatrixException.notFound("Target event not found: " + targetEventId);
        }

        Map<String, Object> target = targetRows.getFirst();
        String targetSender = (String) target.get("sender");
        String targetType = (String) target.get("event_type");
        String targetStateKey = (String) target.get("state_key");

        if (targetStateKey != null && UNREDACTABLE_STATE_TYPES.contains(targetType)) {
            throw MatrixException.forbidden("Cannot redact protected room state event: " + targetType);
        }

        Optional<JsonNode> plOpt = getLatestStateContent(roomId, "m.room.power_levels", "");
        int actorLevel = getUserPowerLevel(plOpt, roomId, ctx.userId());
        if (ctx.userId().equals(targetSender)) {
            int eventsDefault = getThresholdPowerLevel(plOpt, "events_default", 0);
            if (actorLevel < eventsDefault) {
                throw MatrixException.forbidden("Insufficient power level to redact your own event");
            }
        } else {
            int redactRequired = getThresholdPowerLevel(plOpt, "redact", 50);
            if (actorLevel < redactRequired) {
                throw MatrixException.forbidden("Insufficient power level (" + actorLevel + " < " + redactRequired + ") to redact another user's event");
            }
        }

        ObjectNode redactionContent = jsonMapper.createObjectNode();
        redactionContent.put("redacts", targetEventId);
        if (body != null && body.isObject()) {
            String reason = body.path("reason").asString("");
            if (!reason.isBlank()) {
                redactionContent.put("reason", reason);
            }
        }

        InsertedEvent inserted = insertEventInternal(
                roomId, ctx.userId(), "m.room.redaction", null, redactionContent, txnId, targetEventId
        );

        Map<String, Object> redactedBecause = new LinkedHashMap<>();
        redactedBecause.put("event_id", inserted.eventId());
        redactedBecause.put("room_id", roomId);
        redactedBecause.put("sender", ctx.userId());
        redactedBecause.put("type", "m.room.redaction");
        redactedBecause.put("origin_server_ts", inserted.ts());
        redactedBecause.put("redacts", targetEventId);
        redactedBecause.put("content", redactionContent);

        JsonNode origContent = jsonMapper.readTree((String) target.get("content_json"));
        JsonNode strippedContent = stripContentForRedaction(targetType, origContent);

        jdbc.update("""
                UPDATE im_events
                SET content_json = ?, redacted_by_event_id = ?, redacted_by_json = ?
                WHERE room_id = ? AND event_id = ?
                """,
                jsonMapper.writeValueAsString(strippedContent),
                inserted.eventId(),
                jsonMapper.writeValueAsString(redactedBecause),
                roomId, targetEventId
        );

        if (targetStateKey != null) {
            roomStateCache.evictAfterCommit(roomId);
        }
        syncNotifier.notifyUsersAfterCommit(getRoomAffectedUsers(roomId));
        auditService.record(ctx.userId(), ctx.deviceId(), "EVENT_REDACT", "EVENT", targetEventId, "SUCCESS",
                Map.of("room_id", roomId, "redaction_event_id", inserted.eventId()));
        return Map.of("event_id", inserted.eventId());
    }

    private JsonNode stripContentForRedaction(String eventType, JsonNode original) {
        ObjectNode kept = jsonMapper.createObjectNode();
        if (original == null || !original.isObject()) {
            return kept;
        }
        Set<String> allowedKeys = switch (eventType) {
            case "m.room.member" -> Set.of("membership", "join_authorised_via_users_server");
            case "m.room.join_rules" -> Set.of("join_rule", "allow");
            case "m.room.history_visibility" -> Set.of("history_visibility");
            case "m.room.power_levels" -> Set.of(
                    "ban", "events", "events_default", "invite", "kick", "redact", "state_default", "users", "users_default"
            );
            case "m.room.redaction" -> Set.of("redacts");
            default -> Set.of();
        };
        for (String key : allowedKeys) {
            if (original.has(key)) {
                kept.set(key, original.get(key));
            }
        }
        return kept;
    }

    public Map<String, Object> getEvent(AuthContext ctx, String roomId, String eventId) {
        ensureRoomExists(roomId);
        ensureJoined(roomId, ctx.userId());
        List<Map<String, Object>> rows = jdbc.query(
                "SELECT " + EVENT_COLUMNS + " FROM im_events WHERE room_id = ? AND event_id = ? LIMIT 1",
                (rsRow, rn) -> mapEventRow(rsRow, ctx.userId(), true),
                roomId, eventId
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Event not found: " + eventId);
        }
        return rows.getFirst();
    }

    public JsonNode getStateEventContent(AuthContext ctx, String roomId, String eventType, String stateKey) {
        ensureRoomExists(roomId);
        ensureJoined(roomId, ctx.userId());
        String sk = stateKey == null ? "" : stateKey;
        return getLatestStateContent(roomId, eventType, sk)
                .orElseThrow(() -> MatrixException.notFound("State event not found: " + eventType));
    }

    public Map<String, Object> getEventContext(AuthContext ctx, String roomId, String eventId, int limit) {
        ensureRoomExists(roomId);
        ensureJoined(roomId, ctx.userId());

        int safeLimit = Math.min(Math.max(limit, 1), 100);
        int half = Math.max(1, safeLimit / 2);

        List<Long> targetStreams = new ArrayList<>();
        List<Map<String, Object>> targetList = jdbc.query(
                "SELECT " + EVENT_COLUMNS + " FROM im_events WHERE room_id = ? AND event_id = ? LIMIT 1",
                (rsRow, rn) -> {
                    targetStreams.add(rsRow.getLong("stream_id"));
                    return mapEventRow(rsRow, ctx.userId(), true);
                },
                roomId, eventId
        );
        if (targetList.isEmpty()) {
            throw MatrixException.notFound("Event not found: " + eventId);
        }
        long targetStream = targetStreams.getFirst();

        List<Long> beforeIds = new ArrayList<>();
        List<Map<String, Object>> eventsBefore = jdbc.query(
                "SELECT " + EVENT_COLUMNS + " FROM im_events WHERE room_id = ? AND stream_id < ? ORDER BY stream_id DESC LIMIT ?",
                (rsRow, rn) -> {
                    beforeIds.add(rsRow.getLong("stream_id"));
                    return mapEventRow(rsRow, ctx.userId(), true);
                },
                roomId, targetStream, half
        );

        List<Long> afterIds = new ArrayList<>();
        List<Map<String, Object>> eventsAfter = jdbc.query(
                "SELECT " + EVENT_COLUMNS + " FROM im_events WHERE room_id = ? AND stream_id > ? ORDER BY stream_id ASC LIMIT ?",
                (rsRow, rn) -> {
                    afterIds.add(rsRow.getLong("stream_id"));
                    return mapEventRow(rsRow, ctx.userId(), true);
                },
                roomId, targetStream, half
        );

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("event", targetList.getFirst());
        resp.put("events_before", eventsBefore);
        resp.put("events_after", eventsAfter);
        resp.put("start", String.valueOf(beforeIds.isEmpty() ? targetStream : beforeIds.getLast()));
        resp.put("end", String.valueOf(afterIds.isEmpty() ? targetStream : afterIds.getLast()));
        resp.put("state", getCurrentRoomState(roomId));
        return resp;
    }

    public Map<String, Object> getEventRelations(
            AuthContext ctx,
            String roomId,
            String eventId,
            String relType,
            String eventType,
            String fromToken,
            String dir,
            int limit
    ) {
        ensureRoomExists(roomId);
        ensureJoined(roomId, ctx.userId());

        Integer exists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_events WHERE room_id = ? AND event_id = ?",
                Integer.class, roomId, eventId
        );
        if (exists == null || exists == 0) {
            throw MatrixException.notFound("Event not found: " + eventId);
        }

        int safeLimit = Math.min(Math.max(limit, 1), 100);
        boolean backward = !"f".equalsIgnoreCase(dir);
        long fromStream = parseStreamToken(fromToken, backward ? Long.MAX_VALUE : 0L);

        StringBuilder sql = new StringBuilder("SELECT ").append(EVENT_COLUMNS)
                .append(" FROM im_events WHERE room_id = ? AND relates_to_event_id = ? AND redacted_by_event_id IS NULL");
        List<Object> params = new ArrayList<>();
        params.add(roomId);
        params.add(eventId);

        if (relType != null && !relType.isBlank()) {
            sql.append(" AND rel_type = ?");
            params.add(relType);
        }
        if (eventType != null && !eventType.isBlank()) {
            sql.append(" AND event_type = ?");
            params.add(eventType);
        }
        if (backward) {
            sql.append(" AND stream_id < ? ORDER BY stream_id DESC LIMIT ?");
        } else {
            sql.append(" AND stream_id > ? ORDER BY stream_id ASC LIMIT ?");
        }
        params.add(fromStream);
        params.add(safeLimit);

        List<Long> streamIds = new ArrayList<>();
        List<Map<String, Object>> chunk = jdbc.query(
                sql.toString(),
                (rsRow, rn) -> {
                    streamIds.add(rsRow.getLong("stream_id"));
                    return mapEventRow(rsRow, ctx.userId(), true);
                },
                params.toArray()
        );

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("chunk", chunk);
        if (fromToken != null && !fromToken.isBlank()) {
            resp.put("prev_batch", fromToken);
        }
        if (!streamIds.isEmpty() && chunk.size() == safeLimit) {
            resp.put("next_batch", String.valueOf(streamIds.getLast()));
        }
        return resp;
    }

    public Map<String, Object> getJoinedRoomIds(AuthContext ctx) {
        List<String> rooms = jdbc.query(
                "SELECT room_id FROM im_room_members WHERE user_id = ? AND membership = 'join'",
                (rsRow, rn) -> rsRow.getString("room_id"),
                ctx.userId()
        );
        return Map.of("joined_rooms", rooms);
    }

    @Transactional
    public void forgetRoom(AuthContext ctx, String roomId) {
        ensureRoomExists(roomId);
        List<String> m = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rsRow, rn) -> rsRow.getString("membership"),
                roomId, ctx.userId()
        );
        if (!m.isEmpty() && "join".equals(m.getFirst())) {
            throw MatrixException.badRequest("M_UNKNOWN", "User is still joined to room " + roomId);
        }
        jdbc.update(
                "UPDATE im_room_members SET forgotten = TRUE WHERE room_id = ? AND user_id = ?",
                roomId, ctx.userId()
        );
    }
}
