package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.util.*;

/**
 * Manages Matrix ephemeral & read-state features across single-node and Hazelcast clusters:
 * - Atomic distributed typing notifications via Hazelcast EntryProcessor (no RMW lost updates)
 * - Distributed presence status (Hazelcast IMap, peer-scoped delivery)
 * - Batch-optimized persistent read receipts (m.read / m.read.private) & unread notification counts
 */
@Service
public class EphemeralService {

    private static final int SQL_IN_CHUNK_SIZE = 500;
    private static final long TYPING_ENTRY_TTL_SECONDS = 120L;
    private static final String COUNTER_EPHEMERAL_SEQ = "ephemeral_seq";
    private static final Set<String> VALID_PRESENCE = Set.of("online", "offline", "unavailable");
    private static final Set<String> VALID_RECEIPTS = Set.of("m.read", "m.read.private", "m.fully_read");

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate namedJdbc;
    private final MatrixIdUtil idUtil;
    private final JsonMapper jsonMapper;
    private final SyncNotifier syncNotifier;
    private final AuthService authService;
    private final ClusterSupport cluster;

    public EphemeralService(
            JdbcTemplate jdbc,
            NamedParameterJdbcTemplate namedJdbc,
            MatrixIdUtil idUtil,
            JsonMapper jsonMapper,
            SyncNotifier syncNotifier,
            AuthService authService,
            ClusterSupport cluster
    ) {
        this.jdbc = jdbc;
        this.namedJdbc = namedJdbc;
        this.idUtil = idUtil;
        this.jsonMapper = jsonMapper;
        this.syncNotifier = syncNotifier;
        this.authService = authService;
        this.cluster = cluster;
    }

    public long getCurrentEphemeralSeq() {
        return cluster.currentMonotonicSeq(COUNTER_EPHEMERAL_SEQ);
    }

    // ==================== Distributed Typing (Partition-Atomic EntryProcessor) ====================

    public void setTyping(AuthContext ctx, String roomId, String targetUserId, boolean typing, long requestedTimeoutMs) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot set typing status for another user");
        }
        ensureJoined(roomId, ctx.userId());

        long now = System.currentTimeMillis();
        long ttlMs = requestedTimeoutMs <= 0 ? 30_000L : Math.min(Math.max(requestedTimeoutMs, 1_000L), 60_000L);
        long expireAtMs = typing ? now + ttlMs : 0L;

        boolean changed = cluster.updateTypingEntry(
                HazelcastConfig.MAP_TYPING,
                roomId,
                ctx.userId(),
                typing,
                expireAtMs,
                now,
                TYPING_ENTRY_TTL_SECONDS
        );

        if (changed) {
            long seq = cluster.nextMonotonicSeq(COUNTER_EPHEMERAL_SEQ);
            cluster.putLongMax(HazelcastConfig.MAP_ROOM_TYPING_SEQ, roomId, seq, 86_400);
            syncNotifier.notifyUsersAfterCommit(getJoinedRoomMembers(roomId));
        }
    }

    @Scheduled(fixedDelay = 3_000L)
    public void cleanupExpiredTyping() {
        if (!cluster.isClusterLeader()) {
            return;
        }
        long now = System.currentTimeMillis();
        Set<String> changedRooms = cluster.cleanupExpiredTypingEntries(
                HazelcastConfig.MAP_TYPING,
                now,
                TYPING_ENTRY_TTL_SECONDS
        );
        for (String roomId : changedRooms) {
            long seq = cluster.nextMonotonicSeq(COUNTER_EPHEMERAL_SEQ);
            cluster.putLongMax(HazelcastConfig.MAP_ROOM_TYPING_SEQ, roomId, seq, 86_400);
            syncNotifier.notifyUsersAfterCommit(getJoinedRoomMembers(roomId));
        }
    }

    /**
     * Batch-loads typing events for a set of rooms with O(1) Hazelcast getAll round-trips.
     */
    public Map<String, List<String>> getTypingUpdatesBatch(
            Collection<String> roomIds, long prevEphemeralSeq, boolean fullLoad
    ) {
        if (roomIds == null || roomIds.isEmpty()) {
            return Map.of();
        }
        List<String> targetRooms;
        if (fullLoad) {
            targetRooms = new ArrayList<>(roomIds);
        } else {
            Map<String, Long> seqs = cluster.getAllLongs(HazelcastConfig.MAP_ROOM_TYPING_SEQ, roomIds);
            targetRooms = new ArrayList<>();
            for (String rid : roomIds) {
                if (seqs.getOrDefault(rid, 0L) > prevEphemeralSeq) {
                    targetRooms.add(rid);
                }
            }
            if (targetRooms.isEmpty()) {
                return Map.of();
            }
        }

        Map<String, String> rawTyping = cluster.getAllStrings(HazelcastConfig.MAP_TYPING, targetRooms);
        long now = System.currentTimeMillis();
        Map<String, List<String>> result = new LinkedHashMap<>();
        for (String rid : targetRooms) {
            Map<String, Long> map = ClusterSupport.parseTypingEntries(rawTyping.get(rid));
            List<String> active = new ArrayList<>();
            map.forEach((uid, exp) -> {
                if (exp > now) active.add(uid);
            });
            Collections.sort(active);
            if (!fullLoad || !active.isEmpty()) {
                result.put(rid, active);
            }
        }
        return result;
    }

    // ==================== Distributed Presence ====================

    public void setPresence(AuthContext ctx, String targetUserId, String presence, String statusMsg) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        if (!ctx.userId().equals(normalized)) {
            throw MatrixException.forbidden("Cannot update another user's presence");
        }
        String p = (presence == null || presence.isBlank()) ? "online" : presence.trim().toLowerCase(Locale.ROOT);
        if (!VALID_PRESENCE.contains(p)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Invalid presence state: {0}", p);
        }
        String cleanMsg = (statusMsg != null && !statusMsg.isBlank()) ? statusMsg : null;
        long now = System.currentTimeMillis();
        PresenceState prev = readPresence(ctx.userId());
        boolean changed = prev == null || !prev.presence().equals(p) || !Objects.equals(prev.statusMsg(), cleanMsg);
        long seq = changed ? cluster.nextMonotonicSeq(COUNTER_EPHEMERAL_SEQ)
                : (prev != null ? prev.seq() : cluster.nextMonotonicSeq(COUNTER_EPHEMERAL_SEQ));
        writePresence(ctx.userId(), new PresenceState(p, cleanMsg, now, seq));

        if (changed) {
            syncNotifier.notifyUsersAfterCommit(getSharedRoomPeers(ctx.userId()));
        }
    }

    public void touchPresence(String userId, String requestedPresence) {
        if ("offline".equalsIgnoreCase(requestedPresence)) {
            return;
        }
        String p = "unavailable".equalsIgnoreCase(requestedPresence) ? "unavailable" : "online";
        long now = System.currentTimeMillis();
        PresenceState prev = readPresence(userId);
        if (prev == null || !prev.presence().equals(p)) {
            long seq = cluster.nextMonotonicSeq(COUNTER_EPHEMERAL_SEQ);
            writePresence(userId, new PresenceState(p, prev != null ? prev.statusMsg() : null, now, seq));
            syncNotifier.notifyUsersAfterCommit(getSharedRoomPeers(userId));
        } else if (now - prev.lastActiveTs() > 30_000L) {
            writePresence(userId, new PresenceState(prev.presence(), prev.statusMsg(), now, prev.seq()));
        }
    }

    public Map<String, Object> getPresence(String targetUserId) {
        String normalized = idUtil.normalizeUserId(targetUserId);
        PresenceState state = readPresence(normalized);
        if (state == null) {
            return Map.of("presence", "offline", "currently_active", false);
        }
        long ago = Math.max(0L, System.currentTimeMillis() - state.lastActiveTs());
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("presence", state.presence());
        resp.put("last_active_ago", ago);
        resp.put("currently_active", "online".equals(state.presence()) && ago < 120_000L);
        if (state.statusMsg() != null) {
            resp.put("status_msg", state.statusMsg());
        }
        return resp;
    }

    public List<Map<String, Object>> getPeerPresenceEvents(String userId, long prevEphemeralSeq, boolean isInitial) {
        Set<String> peers = getSharedRoomPeers(userId);
        if (peers.isEmpty()) return List.of();

        Map<String, String> rawMap = cluster.getAllStrings(HazelcastConfig.MAP_PRESENCE, peers);
        long now = System.currentTimeMillis();
        List<Map<String, Object>> events = new ArrayList<>();
        for (String peer : peers) {
            PresenceState st = parsePresence(rawMap.get(peer));
            if (st == null) continue;
            if (!isInitial && st.seq() <= prevEphemeralSeq) continue;

            long ago = Math.max(0L, now - st.lastActiveTs());
            Map<String, Object> content = new LinkedHashMap<>();
            content.put("presence", st.presence());
            content.put("last_active_ago", ago);
            content.put("currently_active", "online".equals(st.presence()) && ago < 120_000L);
            if (st.statusMsg() != null) {
                content.put("status_msg", st.statusMsg());
            }
            Map<String, Object> ev = new LinkedHashMap<>();
            ev.put("type", "m.presence");
            ev.put("sender", peer);
            ev.put("content", content);
            events.add(ev);
        }
        return events;
    }

    private PresenceState readPresence(String userId) {
        return parsePresence(cluster.getString(HazelcastConfig.MAP_PRESENCE, userId));
    }

    private PresenceState parsePresence(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            JsonNode n = jsonMapper.readTree(raw);
            String p = n.path("p").asString("offline");
            String msg = n.has("m") && !n.get("m").isNull() ? n.get("m").asString() : null;
            long ts = n.path("t").asLong(0L);
            long seq = n.path("s").asLong(0L);
            return new PresenceState(p, msg, ts, seq);
        } catch (Exception e) {
            return null;
        }
    }

    private void writePresence(String userId, PresenceState st) {
        ObjectNode node = jsonMapper.createObjectNode();
        node.put("p", st.presence());
        if (st.statusMsg() != null) node.put("m", st.statusMsg());
        node.put("t", st.lastActiveTs());
        node.put("s", st.seq());
        cluster.putString(HazelcastConfig.MAP_PRESENCE, userId, jsonMapper.writeValueAsString(node), 86_400);
    }

    // ==================== Read Receipts & Read Markers ====================

    @Transactional
    public void sendReceipt(AuthContext ctx, String roomId, String receiptType, String eventId, String threadId) {
        ensureJoined(roomId, ctx.userId());
        if (receiptType == null || !VALID_RECEIPTS.contains(receiptType)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Unsupported receipt type: {0}", receiptType);
        }
        long eventStreamId = findEventStreamId(roomId, eventId);

        if ("m.fully_read".equals(receiptType)) {
            ObjectNode content = jsonMapper.createObjectNode();
            content.put("event_id", eventId);
            authService.putAccountData(ctx, ctx.userId(), roomId, "m.fully_read", content);
            return;
        }

        String cleanThreadId = (threadId == null || threadId.isBlank()) ? "main" : threadId.trim();
        long streamId = jdbc.queryForObject("SELECT nextval('im_global_seq')", Long.class);
        long now = System.currentTimeMillis();

        int updated = jdbc.update("""
                UPDATE im_receipts
                SET event_id = ?, event_stream_id = ?, ts = ?, stream_id = ?
                WHERE room_id = ? AND receipt_type = ? AND user_id = ? AND thread_id = ?
                """, eventId, eventStreamId, now, streamId, roomId, receiptType, ctx.userId(), cleanThreadId);
        if (updated == 0) {
            jdbc.update("""
                    INSERT INTO im_receipts
                        (room_id, receipt_type, user_id, thread_id, event_id, event_stream_id, ts, stream_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """, roomId, receiptType, ctx.userId(), cleanThreadId, eventId, eventStreamId, now, streamId);
        }

        if ("m.read".equals(receiptType)) {
            syncNotifier.notifyUsersAfterCommit(getJoinedRoomMembers(roomId));
        } else {
            syncNotifier.notifyUsersAfterCommit(List.of(ctx.userId()));
        }
    }

    @Transactional
    public void updateReadMarkers(AuthContext ctx, String roomId, JsonNode body) {
        ensureJoined(roomId, ctx.userId());
        if (body == null || !body.isObject()) return;

        String fullyRead = body.path("m.fully_read").asString("");
        if (!fullyRead.isBlank()) {
            findEventStreamId(roomId, fullyRead);
            ObjectNode content = jsonMapper.createObjectNode();
            content.put("event_id", fullyRead);
            authService.putAccountData(ctx, ctx.userId(), roomId, "m.fully_read", content);
        }

        String readEventId = body.path("m.read").asString("");
        if (!readEventId.isBlank()) {
            sendReceipt(ctx, roomId, "m.read", readEventId, "main");
        }

        String privateReadEventId = body.path("m.read.private").asString("");
        if (!privateReadEventId.isBlank()) {
            sendReceipt(ctx, roomId, "m.read.private", privateReadEventId, "main");
        }
    }

    /**
     * Batch-loads read receipt events for multiple rooms in a single SQL query (zero N+1).
     */
    public Map<String, Map<String, Object>> getRoomReceiptEventsBatch(
            Collection<String> roomIds, String viewerUserId, long fromStream, long currentMax, boolean fullLoad
    ) {
        if (roomIds == null || roomIds.isEmpty()) {
            return Map.of();
        }
        if (!fullLoad && currentMax <= fromStream) {
            return Map.of();
        }

        // roomId -> (eventId -> (receiptType -> (userId -> meta)))
        Map<String, Map<String, Map<String, Map<String, Map<String, Object>>>>> byRoom = new LinkedHashMap<>();
        List<String> idList = new ArrayList<>(new LinkedHashSet<>(roomIds));

        String sql = fullLoad
                ? """
                  SELECT room_id, receipt_type, user_id, thread_id, event_id, ts
                  FROM im_receipts
                  WHERE room_id IN (:roomIds) AND stream_id <= :currentMax
                    AND (receipt_type = 'm.read' OR user_id = :viewerUserId)
                  """
                : """
                  SELECT room_id, receipt_type, user_id, thread_id, event_id, ts
                  FROM im_receipts
                  WHERE room_id IN (:roomIds) AND stream_id > :fromStream AND stream_id <= :currentMax
                    AND (receipt_type = 'm.read' OR user_id = :viewerUserId)
                  """;

        for (int i = 0; i < idList.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = idList.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, idList.size()));
            Map<String, Object> params = new LinkedHashMap<>();
            params.put("roomIds", chunk);
            params.put("currentMax", currentMax);
            params.put("viewerUserId", viewerUserId);
            if (!fullLoad) params.put("fromStream", fromStream);

            namedJdbc.query(sql, params, rs -> {
                String rid = rs.getString("room_id");
                String eventId = rs.getString("event_id");
                String rType = rs.getString("receipt_type");
                String uid = rs.getString("user_id");
                String threadId = rs.getString("thread_id");
                long ts = rs.getLong("ts");

                Map<String, Object> meta = new LinkedHashMap<>();
                meta.put("ts", ts);
                if (threadId != null && !"main".equals(threadId)) {
                    meta.put("thread_id", threadId);
                }
                byRoom.computeIfAbsent(rid, k -> new LinkedHashMap<>())
                        .computeIfAbsent(eventId, k -> new LinkedHashMap<>())
                        .computeIfAbsent(rType, k -> new LinkedHashMap<>())
                        .put(uid, meta);
            });
        }

        Map<String, Map<String, Object>> result = new LinkedHashMap<>();
        byRoom.forEach((rid, content) -> result.put(rid, Map.of("type", "m.receipt", "content", content)));
        return result;
    }

    /**
     * Batch-computes unread notification counts for multiple rooms in a single ANSI SQL query (zero N+1).
     */
    public Map<String, Integer> getUnreadNotificationCountsBatch(Collection<String> roomIds, String viewerUserId) {
        if (roomIds == null || roomIds.isEmpty()) {
            return Map.of();
        }
        Map<String, Integer> counts = new LinkedHashMap<>();
        List<String> idList = new ArrayList<>(new LinkedHashSet<>(roomIds));

        String sql = """
                SELECT e.room_id, COUNT(*) AS cnt
                FROM im_events e
                LEFT JOIN (
                    SELECT room_id, MAX(event_stream_id) AS max_read
                    FROM im_receipts
                    WHERE user_id = :viewerUserId
                      AND room_id IN (:roomIds)
                      AND receipt_type IN ('m.read', 'm.read.private')
                      AND thread_id = 'main'
                    GROUP BY room_id
                ) r ON e.room_id = r.room_id
                WHERE e.room_id IN (:roomIds)
                  AND e.stream_id > COALESCE(r.max_read, 0)
                  AND e.sender <> :viewerUserId
                  AND e.event_type IN ('m.room.message', 'm.room.encrypted')
                  AND e.redacted_by_event_id IS NULL
                GROUP BY e.room_id
                """;

        for (int i = 0; i < idList.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = idList.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, idList.size()));
            namedJdbc.query(
                    sql,
                    Map.of("roomIds", chunk, "viewerUserId", viewerUserId),
                    rs -> {
                        counts.put(rs.getString("room_id"), rs.getInt("cnt"));
                    }
            );
        }
        return counts;
    }

    // ==================== Internal Helpers ====================

    private long findEventStreamId(String roomId, String eventId) {
        List<Long> rows = jdbc.query(
                "SELECT stream_id FROM im_events WHERE room_id = ? AND event_id = ? LIMIT 1",
                (rs, rn) -> rs.getLong("stream_id"),
                roomId, eventId
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Event not found in room: {0}", eventId);
        }
        return rows.getFirst();
    }

    private void ensureJoined(String roomId, String userId) {
        List<String> m = jdbc.query(
                "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                (rs, rn) -> rs.getString("membership"),
                roomId, userId
        );
        if (m.isEmpty() || !"join".equals(m.getFirst())) {
            throw MatrixException.forbidden("User is not joined to room {0}", roomId);
        }
    }

    private List<String> getJoinedRoomMembers(String roomId) {
        return jdbc.query(
                "SELECT user_id FROM im_room_members WHERE room_id = ? AND membership = 'join'",
                (rs, rn) -> rs.getString("user_id"),
                roomId
        );
    }

    private Set<String> getSharedRoomPeers(String userId) {
        List<String> peers = jdbc.query("""
                SELECT DISTINCT rm2.user_id
                FROM im_room_members rm1
                JOIN im_room_members rm2 ON rm1.room_id = rm2.room_id
                WHERE rm1.user_id = ? AND rm1.membership = 'join' AND rm2.membership = 'join'
                """, (rs, rn) -> rs.getString("user_id"), userId);
        Set<String> set = new HashSet<>(peers);
        set.add(userId);
        return set;
    }

    private record PresenceState(String presence, String statusMsg, long lastActiveTs, long seq) {}
}
