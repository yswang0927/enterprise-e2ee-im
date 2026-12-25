package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.async.DeferredResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * High-throughput Matrix /_matrix/client/v3/sync engine:
 * - Zero N+1 queries: all room timelines, states (via RoomStateCache), summaries, account_data,
 *   receipts, typing, and unread counts are loaded in O(1) batch operations.
 * - Register-before-check Dekker protocol eliminates redundant double DB scans while preserving
 *   zero missed-wakeup guarantees across local and Hazelcast cluster nodes.
 * - Zero DB queries on idle long-poll timeout (reuses cached device key counts).
 */
@Service
public class SyncService {

    private static final int SQL_IN_CHUNK_SIZE = 500;

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate namedJdbc;
    private final JsonMapper jsonMapper;
    private final RoomService roomService;
    private final KeyService keyService;
    private final AuthService authService;
    private final EphemeralService ephemeralService;
    private final SyncNotifier syncNotifier;
    private final MatrixProperties props;

    public SyncService(
            JdbcTemplate jdbc,
            NamedParameterJdbcTemplate namedJdbc,
            JsonMapper jsonMapper,
            RoomService roomService,
            KeyService keyService,
            AuthService authService,
            EphemeralService ephemeralService,
            SyncNotifier syncNotifier,
            MatrixProperties props
    ) {
        this.jdbc = jdbc;
        this.namedJdbc = namedJdbc;
        this.jsonMapper = jsonMapper;
        this.roomService = roomService;
        this.keyService = keyService;
        this.authService = authService;
        this.ephemeralService = ephemeralService;
        this.syncNotifier = syncNotifier;
        this.props = props;
    }

    public DeferredResult<ResponseEntity<Map<String, Object>>> sync(
            AuthContext ctx,
            String filterParam,
            String sinceToken,
            long requestedTimeoutMs,
            String setPresence
    ) {
        long timeoutMs = Math.min(Math.max(requestedTimeoutMs, 0), props.syncMaxTimeoutMs());
        SyncCursor cursor = parseCursor(sinceToken);
        ParsedFilter filter = parseFilter(authService.resolveSyncFilter(ctx.userId(), filterParam));

        ephemeralService.touchPresence(ctx.userId(), setPresence);

        // Only delete to_device messages that the client actually received and acknowledged in the previous /sync
        if (cursor != null && cursor.toDeviceAck() > 0) {
            jdbc.update(
                    "DELETE FROM im_to_device_messages WHERE target_user_id = ? AND target_device_id = ? AND stream_id <= ?",
                    ctx.userId(), ctx.deviceId(), cursor.toDeviceAck()
            );
        }

        // Fast path for initial sync or zero-timeout poll (no waiter registration needed)
        if (cursor == null || timeoutMs == 0) {
            SyncResult immediate = buildSyncResponse(ctx, cursor, filter);
            DeferredResult<ResponseEntity<Map<String, Object>>> dr = new DeferredResult<>(0L);
            dr.setResult(ResponseEntity.ok(immediate.body()));
            return dr;
        }

        // Register-before-check Dekker protocol:
        // Avoids scanning the DB twice on every idle /sync while guaranteeing zero missed wakeups.
        DeferredResult<ResponseEntity<Map<String, Object>>> dr = new DeferredResult<>(timeoutMs);
        AtomicBoolean completed = new AtomicBoolean(false);
        AtomicBoolean armed = new AtomicBoolean(false);
        AtomicBoolean wokenDuringCheck = new AtomicBoolean(false);

        Runnable wakeup = new Runnable() {
            @Override
            public void run() {
                wokenDuringCheck.set(true);
                if (!armed.get()) {
                    return;
                }
                if (!completed.compareAndSet(false, true)) return;
                syncNotifier.unregister(ctx.userId(), ctx.deviceId(), this);
                try {
                    SyncResult delta = buildSyncResponse(ctx, cursor, filter);
                    dr.setResult(ResponseEntity.ok(delta.body()));
                } catch (Exception e) {
                    dr.setErrorResult(e);
                }
            }
        };

        syncNotifier.register(ctx.userId(), ctx.deviceId(), wakeup);

        SyncResult immediate;
        try {
            immediate = buildSyncResponse(ctx, cursor, filter);
        } catch (RuntimeException ex) {
            syncNotifier.unregister(ctx.userId(), ctx.deviceId(), wakeup);
            throw ex;
        }

        if (immediate.hasUpdates()) {
            if (completed.compareAndSet(false, true)) {
                syncNotifier.unregister(ctx.userId(), ctx.deviceId(), wakeup);
                dr.setResult(ResponseEntity.ok(immediate.body()));
            }
            return dr;
        }

        // Cache key counts from immediate check so timeout needs ZERO DB queries
        KeyService.DeviceKeyCounts cachedKeyCounts = immediate.keyCounts();
        dr.onTimeout(() -> {
            if (completed.compareAndSet(false, true)) {
                syncNotifier.unregister(ctx.userId(), ctx.deviceId(), wakeup);
                dr.setResult(ResponseEntity.ok(buildEmptySyncResponse(cursor, cachedKeyCounts)));
            }
        });
        dr.onCompletion(() -> syncNotifier.unregister(ctx.userId(), ctx.deviceId(), wakeup));

        armed.set(true);
        // Only perform a second DB check if a wakeup actually raced during the initial scan
        if (wokenDuringCheck.get()) {
            wakeup.run();
        }

        return dr;
    }

    private SyncResult buildSyncResponse(AuthContext ctx, SyncCursor cursor, ParsedFilter filter) {
        String userId = ctx.userId();
        String deviceId = ctx.deviceId();
        boolean isInitial = (cursor == null);
        long fromStream = isInitial ? 0L : cursor.eventStream();
        long prevToDeviceAck = isInitial ? 0L : cursor.toDeviceAck();
        long prevEphemeralSeq = isInitial ? 0L : cursor.ephemeralSeq();
        long currentMax = getCurrentMaxStreamId();
        long currentEphemeralSeq = ephemeralService.getCurrentEphemeralSeq();
        boolean hasUpdates = false;

        // 1. To-Device messages
        AtomicLong maxDeliveredToDeviceId = new AtomicLong(prevToDeviceAck);
        List<Map<String, Object>> toDeviceEvents = jdbc.query("""
                SELECT stream_id, sender_user_id, event_type, content_json
                FROM im_to_device_messages
                WHERE target_user_id = ? AND target_device_id = ?
                ORDER BY stream_id ASC
                """,
                (rs, rn) -> {
                    long sid = rs.getLong("stream_id");
                    maxDeliveredToDeviceId.accumulateAndGet(sid, Math::max);
                    Map<String, Object> ev = new LinkedHashMap<>();
                    ev.put("type", rs.getString("event_type"));
                    ev.put("sender", rs.getString("sender_user_id"));
                    ev.put("content", jsonMapper.readTree(rs.getString("content_json")));
                    return ev;
                },
                userId, deviceId
        );
        if (!toDeviceEvents.isEmpty()) hasUpdates = true;

        // 2. Device list changes (incremental & scoped to self + shared-room peers)
        List<String> changedDevices = List.of();
        if (!isInitial && currentMax > fromStream) {
            changedDevices = jdbc.query("""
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
                    fromStream, currentMax, userId, userId
            );
            if (!changedDevices.isEmpty()) hasUpdates = true;
        }

        // 3. Global account data
        List<Map<String, Object>> accountDataEvents = List.of();
        if (filter.includeAccountData() && (isInitial || currentMax > fromStream)) {
            accountDataEvents = jdbc.query("""
                    SELECT data_type, content_json
                    FROM im_account_data
                    WHERE user_id = ? AND room_id = '' AND stream_id > ? AND stream_id <= ?
                    """,
                    (rs, rn) -> Map.<String, Object>of(
                            "type", rs.getString("data_type"),
                            "content", jsonMapper.readTree(rs.getString("content_json"))
                    ),
                    userId, fromStream, currentMax
            );
            if (!accountDataEvents.isEmpty()) hasUpdates = true;
        }

        // 4. Presence (peer-scoped, O(1) Hazelcast getAll)
        List<Map<String, Object>> presenceEvents = List.of();
        if (filter.includePresence() && (isInitial || currentEphemeralSeq > prevEphemeralSeq)) {
            presenceEvents = ephemeralService.getPeerPresenceEvents(userId, prevEphemeralSeq, isInitial);
            if (!presenceEvents.isEmpty()) hasUpdates = true;
        }

        // 5. Partition user's rooms by sync mode (ZERO per-room queries inside loops!)
        List<Map<String, Object>> memberships = jdbc.queryForList(
                "SELECT room_id, membership, updated_stream_id, forgotten FROM im_room_members WHERE user_id = ?",
                userId
        );

        List<String> fullLoadJoinedIds = new ArrayList<>();
        List<String> incrementalJoinedIds = new ArrayList<>();
        List<String> invitedToEmitIds = new ArrayList<>();
        List<String> leftToEmitIds = new ArrayList<>();

        for (Map<String, Object> m : memberships) {
            String roomId = (String) m.get("room_id");
            String membership = (String) m.get("membership");
            long updatedStream = ((Number) m.get("updated_stream_id")).longValue();
            boolean forgotten = Boolean.TRUE.equals(m.get("forgotten"));

            if ("join".equals(membership)) {
                boolean newlyJoined = !isInitial && updatedStream > fromStream;
                if (isInitial || newlyJoined) {
                    fullLoadJoinedIds.add(roomId);
                } else {
                    incrementalJoinedIds.add(roomId);
                }
            } else if ("invite".equals(membership)) {
                if (isInitial || updatedStream > fromStream) {
                    invitedToEmitIds.add(roomId);
                }
            } else if ("leave".equals(membership) && !forgotten) {
                if (!isInitial && updatedStream > fromStream) {
                    leftToEmitIds.add(roomId);
                }
            }
        }

        Map<String, Object> joinedRooms = new LinkedHashMap<>();
        Map<String, Object> invitedRooms = new LinkedHashMap<>();
        Map<String, Object> leftRooms = new LinkedHashMap<>();

        // 5a. Batch-load room states for full-load joined rooms + invited rooms (via RoomStateCache!)
        List<String> stateNeededIds = new ArrayList<>(fullLoadJoinedIds.size() + invitedToEmitIds.size());
        stateNeededIds.addAll(fullLoadJoinedIds);
        stateNeededIds.addAll(invitedToEmitIds);
        Map<String, List<Map<String, Object>>> cachedStates = stateNeededIds.isEmpty()
                ? Map.of()
                : roomService.getCurrentRoomStatesBatch(stateNeededIds);

        // 5b. Process full-load joined rooms (initial sync or newly joined) in O(1) batch queries
        Map<String, PendingJoinedRoom> pendingJoined = new LinkedHashMap<>();
        if (!fullLoadJoinedIds.isEmpty()) {
            Map<String, TimelineBatch> initialTimelines = loadInitialTimelinesBatch(
                    fullLoadJoinedIds, userId, currentMax, filter.timelineLimit()
            );
            Map<String, Map<String, Object>> summaries = loadRoomSummariesBatch(fullLoadJoinedIds, userId);
            Map<String, List<Map<String, Object>>> fullRoomAccountData = filter.includeRoomAccountData()
                    ? loadRoomAccountDataBatch(userId, fullLoadJoinedIds, 0L, currentMax, true)
                    : Map.of();
            Map<String, Map<String, Object>> fullReceipts = filter.includeRoomEphemeral()
                    ? ephemeralService.getRoomReceiptEventsBatch(fullLoadJoinedIds, userId, 0L, currentMax, true)
                    : Map.of();
            Map<String, List<String>> fullTyping = filter.includeRoomEphemeral()
                    ? ephemeralService.getTypingUpdatesBatch(fullLoadJoinedIds, 0L, true)
                    : Map.of();

            for (String roomId : fullLoadJoinedIds) {
                TimelineBatch tl = initialTimelines.getOrDefault(roomId, new TimelineBatch(List.of(), false, fromStream));
                List<Map<String, Object>> stateEvents = cachedStates.getOrDefault(roomId, List.of());
                if (filter.lazyLoadMembers()) {
                    stateEvents = applyLazyLoadMembers(stateEvents, tl.events(), userId);
                }
                List<Map<String, Object>> ephemeral = new ArrayList<>();
                List<String> typingUsers = fullTyping.get(roomId);
                if (typingUsers != null && !typingUsers.isEmpty()) {
                    ephemeral.add(Map.of("type", "m.typing", "content", Map.of("user_ids", typingUsers)));
                }
                Map<String, Object> receiptEv = fullReceipts.get(roomId);
                if (receiptEv != null) {
                    ephemeral.add(receiptEv);
                }
                List<Map<String, Object>> roomAd = fullRoomAccountData.getOrDefault(roomId, List.of());
                pendingJoined.put(roomId, new PendingJoinedRoom(
                        stateEvents, tl.events(), tl.limited(), tl.prevBatch(), ephemeral, roomAd, summaries.get(roomId)
                ));
                hasUpdates = true;
            }
        }

        // 5c. Process steady-state incremental joined rooms in O(1) batch queries
        if (!incrementalJoinedIds.isEmpty()) {
            Map<String, List<Map<String, Object>>> incEvents = (currentMax > fromStream)
                    ? loadIncrementalEventsBatch(incrementalJoinedIds, userId, fromStream, currentMax)
                    : Map.of();
            Map<String, List<Map<String, Object>>> incRoomAd = (filter.includeRoomAccountData() && currentMax > fromStream)
                    ? loadRoomAccountDataBatch(userId, incrementalJoinedIds, fromStream, currentMax, false)
                    : Map.of();
            Map<String, Map<String, Object>> incReceipts = (filter.includeRoomEphemeral() && currentMax > fromStream)
                    ? ephemeralService.getRoomReceiptEventsBatch(incrementalJoinedIds, userId, fromStream, currentMax, false)
                    : Map.of();
            Map<String, List<String>> incTyping = (filter.includeRoomEphemeral() && currentEphemeralSeq > prevEphemeralSeq)
                    ? ephemeralService.getTypingUpdatesBatch(incrementalJoinedIds, prevEphemeralSeq, false)
                    : Map.of();

            Set<String> activeIncRooms = new LinkedHashSet<>();
            activeIncRooms.addAll(incEvents.keySet());
            activeIncRooms.addAll(incRoomAd.keySet());
            activeIncRooms.addAll(incReceipts.keySet());
            activeIncRooms.addAll(incTyping.keySet());

            for (String roomId : activeIncRooms) {
                List<Map<String, Object>> evs = incEvents.getOrDefault(roomId, List.of());
                List<Map<String, Object>> roomAd = incRoomAd.getOrDefault(roomId, List.of());
                List<Map<String, Object>> ephemeral = new ArrayList<>();
                if (incTyping.containsKey(roomId)) {
                    ephemeral.add(Map.of("type", "m.typing", "content", Map.of("user_ids", incTyping.get(roomId))));
                }
                Map<String, Object> receiptEv = incReceipts.get(roomId);
                if (receiptEv != null) {
                    ephemeral.add(receiptEv);
                }
                if (!evs.isEmpty() || !ephemeral.isEmpty() || !roomAd.isEmpty()) {
                    pendingJoined.put(roomId, new PendingJoinedRoom(
                            List.of(), evs, false, fromStream, ephemeral, roomAd, null
                    ));
                    hasUpdates = true;
                }
            }
        }

        // 5d. Single batch query for unread notification counts across ONLY the emitted joined rooms
        if (!pendingJoined.isEmpty()) {
            Map<String, Integer> unreadCounts = ephemeralService.getUnreadNotificationCountsBatch(
                    pendingJoined.keySet(), userId
            );
            pendingJoined.forEach((roomId, p) -> joinedRooms.put(roomId, buildJoinedRoomBlock(
                    p.stateEvents(), p.timelineEvents(), p.limited(), p.prevBatch(),
                    p.ephemeralEvents(), p.roomAccountData(), p.summary(),
                    unreadCounts.getOrDefault(roomId, 0)
            )));
        }

        // 5e. Invited rooms (served from RoomStateCache batch!)
        for (String roomId : invitedToEmitIds) {
            List<Map<String, Object>> strippedState = cachedStates.getOrDefault(roomId, List.of());
            invitedRooms.put(roomId, Map.of("invite_state", Map.of("events", strippedState)));
            hasUpdates = true;
        }

        // 5f. Left rooms (single batch query!)
        if (!leftToEmitIds.isEmpty()) {
            Map<String, List<Map<String, Object>>> leaveEventsByRoom = (currentMax > fromStream)
                    ? loadIncrementalEventsBatch(leftToEmitIds, userId, fromStream, currentMax)
                    : Map.of();
            for (String roomId : leftToEmitIds) {
                leftRooms.put(roomId, Map.of(
                        "state", Map.of("events", List.of()),
                        "timeline", Map.of("events", leaveEventsByRoom.getOrDefault(roomId, List.of()), "limited", false)
                ));
                hasUpdates = true;
            }
        }

        long nextEventStream = Math.max(fromStream, currentMax);
        long nextEphemeralSeq = Math.max(prevEphemeralSeq, currentEphemeralSeq);
        String nextBatch = nextEventStream + "_" + maxDeliveredToDeviceId.get() + "_" + nextEphemeralSeq;
        KeyService.DeviceKeyCounts keyCounts = keyService.getDeviceKeyCounts(userId, deviceId);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("next_batch", nextBatch);
        body.put("rooms", Map.of(
                "join", joinedRooms,
                "invite", invitedRooms,
                "leave", leftRooms
        ));
        body.put("to_device", Map.of("events", toDeviceEvents));
        body.put("device_lists", Map.of("changed", changedDevices, "left", List.of()));
        body.put("device_one_time_keys_count", keyCounts.oneTimeKeyCounts());
        body.put("device_unused_fallback_key_types", keyCounts.unusedFallbackKeyTypes());
        body.put("account_data", Map.of("events", accountDataEvents));
        body.put("presence", Map.of("events", presenceEvents));

        return new SyncResult(hasUpdates, body, keyCounts);
    }

    // ==================== Batch SQL Loaders (100% ANSI SQL, Zero N+1) ====================

    private Map<String, TimelineBatch> loadInitialTimelinesBatch(
            List<String> roomIds, String viewerUserId, long currentMax, int limit
    ) {
        Map<String, List<Map<String, Object>>> eventsByRoomDesc = new LinkedHashMap<>();
        Map<String, List<Long>> streamsByRoomDesc = new LinkedHashMap<>();
        int fetchLimit = limit + 1;

        String sql = "SELECT " + RoomService.EVENT_COLUMNS + " FROM (" +
                "  SELECT " + RoomService.EVENT_COLUMNS + ", " +
                "         ROW_NUMBER() OVER (PARTITION BY room_id ORDER BY stream_id DESC) AS rn " +
                "  FROM im_events " +
                "  WHERE room_id IN (:roomIds) AND stream_id <= :currentMax" +
                ") ranked WHERE rn <= :fetchLimit ORDER BY room_id ASC, stream_id DESC";

        for (int i = 0; i < roomIds.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = roomIds.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, roomIds.size()));
            namedJdbc.query(
                    sql,
                    Map.of("roomIds", chunk, "currentMax", currentMax, "fetchLimit", fetchLimit),
                    rs -> {
                        String rid = rs.getString("room_id");
                        streamsByRoomDesc.computeIfAbsent(rid, k -> new ArrayList<>()).add(rs.getLong("stream_id"));
                        eventsByRoomDesc.computeIfAbsent(rid, k -> new ArrayList<>())
                                .add(roomService.mapEventRow(rs, viewerUserId, false));
                    }
            );
        }

        Map<String, TimelineBatch> result = new LinkedHashMap<>();
        for (String rid : roomIds) {
            List<Map<String, Object>> desc = eventsByRoomDesc.getOrDefault(rid, List.of());
            List<Long> streams = streamsByRoomDesc.getOrDefault(rid, List.of());
            boolean limited = desc.size() > limit;
            if (limited) {
                desc = new ArrayList<>(desc.subList(0, limit));
                streams = new ArrayList<>(streams.subList(0, limit));
            } else {
                desc = new ArrayList<>(desc);
            }
            Collections.reverse(desc);
            long prevBatch = streams.isEmpty() ? 0L : streams.getLast();
            result.put(rid, new TimelineBatch(desc, limited, prevBatch));
        }
        return result;
    }

    private Map<String, List<Map<String, Object>>> loadIncrementalEventsBatch(
            List<String> roomIds, String viewerUserId, long fromStream, long currentMax
    ) {
        Map<String, List<Map<String, Object>>> result = new LinkedHashMap<>();
        String sql = "SELECT " + RoomService.EVENT_COLUMNS +
                " FROM im_events " +
                " WHERE room_id IN (:roomIds) AND stream_id > :fromStream AND stream_id <= :currentMax " +
                " ORDER BY room_id ASC, stream_id ASC";

        for (int i = 0; i < roomIds.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = roomIds.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, roomIds.size()));
            namedJdbc.query(
                    sql,
                    Map.of("roomIds", chunk, "fromStream", fromStream, "currentMax", currentMax),
                    rs -> {
                        String rid = rs.getString("room_id");
                        result.computeIfAbsent(rid, k -> new ArrayList<>())
                                .add(roomService.mapEventRow(rs, viewerUserId, false));
                    }
            );
        }
        return result;
    }

    private Map<String, List<Map<String, Object>>> loadRoomAccountDataBatch(
            String userId, List<String> roomIds, long fromStream, long currentMax, boolean fullLoad
    ) {
        Map<String, List<Map<String, Object>>> result = new LinkedHashMap<>();
        String sql = fullLoad
                ? """
                  SELECT room_id, data_type, content_json
                  FROM im_account_data
                  WHERE user_id = :userId AND room_id IN (:roomIds) AND stream_id <= :currentMax
                  """
                : """
                  SELECT room_id, data_type, content_json
                  FROM im_account_data
                  WHERE user_id = :userId AND room_id IN (:roomIds)
                    AND stream_id > :fromStream AND stream_id <= :currentMax
                  """;

        for (int i = 0; i < roomIds.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = roomIds.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, roomIds.size()));
            Map<String, Object> params = new LinkedHashMap<>();
            params.put("userId", userId);
            params.put("roomIds", chunk);
            params.put("currentMax", currentMax);
            if (!fullLoad) params.put("fromStream", fromStream);

            namedJdbc.query(sql, params, rs -> {
                String rid = rs.getString("room_id");
                result.computeIfAbsent(rid, k -> new ArrayList<>()).add(Map.of(
                        "type", rs.getString("data_type"),
                        "content", jsonMapper.readTree(rs.getString("content_json"))
                ));
            });
        }
        return result;
    }

    private Map<String, Map<String, Object>> loadRoomSummariesBatch(List<String> roomIds, String viewerUserId) {
        Map<String, Integer> joinedCounts = new LinkedHashMap<>();
        Map<String, Integer> invitedCounts = new LinkedHashMap<>();
        Map<String, List<String>> joinedHeroes = new LinkedHashMap<>();
        Map<String, List<String>> invitedHeroes = new LinkedHashMap<>();

        String sql = """
                SELECT room_id, user_id, membership
                FROM im_room_members
                WHERE room_id IN (:roomIds) AND membership IN ('join', 'invite')
                """;

        for (int i = 0; i < roomIds.size(); i += SQL_IN_CHUNK_SIZE) {
            List<String> chunk = roomIds.subList(i, Math.min(i + SQL_IN_CHUNK_SIZE, roomIds.size()));
            namedJdbc.query(sql, Map.of("roomIds", chunk), rs -> {
                String rid = rs.getString("room_id");
                String uid = rs.getString("user_id");
                String mem = rs.getString("membership");
                if ("join".equals(mem)) {
                    joinedCounts.merge(rid, 1, Integer::sum);
                    if (!viewerUserId.equals(uid)) {
                        joinedHeroes.computeIfAbsent(rid, k -> new ArrayList<>()).add(uid);
                    }
                } else if ("invite".equals(mem)) {
                    invitedCounts.merge(rid, 1, Integer::sum);
                    if (!viewerUserId.equals(uid)) {
                        invitedHeroes.computeIfAbsent(rid, k -> new ArrayList<>()).add(uid);
                    }
                }
            });
        }

        Map<String, Map<String, Object>> summaries = new LinkedHashMap<>();
        for (String rid : roomIds) {
            List<String> heroes = new ArrayList<>(joinedHeroes.getOrDefault(rid, List.of()));
            heroes.addAll(invitedHeroes.getOrDefault(rid, List.of()));
            if (heroes.size() > 5) {
                heroes = heroes.subList(0, 5);
            }
            Map<String, Object> summary = new LinkedHashMap<>();
            summary.put("m.joined_member_count", joinedCounts.getOrDefault(rid, 0));
            summary.put("m.invited_member_count", invitedCounts.getOrDefault(rid, 0));
            if (!heroes.isEmpty()) {
                summary.put("m.heroes", heroes);
            }
            summaries.put(rid, summary);
        }
        return summaries;
    }

    private List<Map<String, Object>> applyLazyLoadMembers(
            List<Map<String, Object>> stateEvents,
            List<Map<String, Object>> timelineEvents,
            String viewerUserId
    ) {
        long memberEventCount = stateEvents.stream().filter(ev -> "m.room.member".equals(ev.get("type"))).count();
        if (memberEventCount <= 6) {
            return stateEvents;
        }
        Set<String> neededUsers = new HashSet<>();
        neededUsers.add(viewerUserId);
        for (Map<String, Object> ev : timelineEvents) {
            Object sender = ev.get("sender");
            if (sender != null) neededUsers.add(sender.toString());
        }
        return stateEvents.stream().filter(ev -> {
            if (!"m.room.member".equals(ev.get("type"))) return true;
            Object sk = ev.get("state_key");
            return sk != null && neededUsers.contains(sk.toString());
        }).toList();
    }

    private Map<String, Object> buildJoinedRoomBlock(
            List<Map<String, Object>> stateEvents,
            List<Map<String, Object>> timelineEvents,
            boolean limited,
            long prevBatch,
            List<Map<String, Object>> ephemeralEvents,
            List<Map<String, Object>> roomAccountData,
            Map<String, Object> summary,
            int unreadCount
    ) {
        Map<String, Object> block = new LinkedHashMap<>();
        if (summary != null) {
            block.put("summary", summary);
        }
        block.put("state", Map.of("events", stateEvents));
        block.put("timeline", Map.of(
                "events", timelineEvents,
                "limited", limited,
                "prev_batch", String.valueOf(prevBatch)
        ));
        block.put("ephemeral", Map.of("events", ephemeralEvents));
        block.put("account_data", Map.of("events", roomAccountData));
        block.put("unread_notifications", Map.of("highlight_count", 0, "notification_count", unreadCount));
        return block;
    }

    private Map<String, Object> buildEmptySyncResponse(SyncCursor cursor, KeyService.DeviceKeyCounts keyCounts) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("next_batch", cursor.eventStream() + "_" + cursor.toDeviceAck() + "_" + cursor.ephemeralSeq());
        body.put("rooms", Map.of("join", Map.of(), "invite", Map.of(), "leave", Map.of()));
        body.put("to_device", Map.of("events", List.of()));
        body.put("device_lists", Map.of("changed", List.of(), "left", List.of()));
        body.put("device_one_time_keys_count", keyCounts.oneTimeKeyCounts());
        body.put("device_unused_fallback_key_types", keyCounts.unusedFallbackKeyTypes());
        body.put("account_data", Map.of("events", List.of()));
        body.put("presence", Map.of("events", List.of()));
        return body;
    }

    private long getCurrentMaxStreamId() {
        Long val = jdbc.queryForObject("""
                SELECT GREATEST(
                    COALESCE((SELECT MAX(stream_id) FROM im_events), 0),
                    COALESCE((SELECT MAX(stream_id) FROM im_device_list_changes), 0),
                    COALESCE((SELECT MAX(stream_id) FROM im_account_data), 0),
                    COALESCE((SELECT MAX(stream_id) FROM im_receipts), 0)
                )
                """, Long.class);
        return val == null ? 0L : val;
    }

    private ParsedFilter parseFilter(JsonNode root) {
        if (root == null || !root.isObject()) {
            return new ParsedFilter(50, false, true, true, true, true);
        }
        JsonNode room = root.path("room");
        JsonNode timeline = room.path("timeline");
        JsonNode state = room.path("state");

        int limit = timeline.has("limit") ? timeline.path("limit").asInt(50) : 50;
        limit = Math.min(Math.max(limit, 1), 200);

        boolean lazyLoad = state.path("lazy_load_members").asBoolean(false)
                || timeline.path("lazy_load_members").asBoolean(false);

        boolean includePresence = !isFilterSectionDisabled(root.path("presence"));
        boolean includeAccountData = !isFilterSectionDisabled(root.path("account_data"));
        boolean includeRoomEphemeral = !isFilterSectionDisabled(room.path("ephemeral"));
        boolean includeRoomAccountData = !isFilterSectionDisabled(room.path("account_data"));

        return new ParsedFilter(limit, lazyLoad, includePresence, includeAccountData, includeRoomEphemeral, includeRoomAccountData);
    }

    private boolean isFilterSectionDisabled(JsonNode section) {
        if (section == null || !section.isObject()) return false;
        JsonNode types = section.get("types");
        if (types != null && types.isArray() && types.isEmpty()) {
            return true;
        }
        JsonNode notTypes = section.get("not_types");
        if (notTypes != null && notTypes.isArray()) {
            for (JsonNode nt : notTypes) {
                if ("*".equals(nt.asString(""))) return true;
            }
        }
        return false;
    }

    private SyncCursor parseCursor(String since) {
        if (since == null || since.isBlank()) return null;
        try {
            String[] parts = since.trim().split("_");
            if (parts.length >= 3) {
                return new SyncCursor(
                        Long.parseLong(parts[0]),
                        Long.parseLong(parts[1]),
                        Long.parseLong(parts[2])
                );
            }
            if (parts.length == 2) {
                return new SyncCursor(Long.parseLong(parts[0]), Long.parseLong(parts[1]), 0L);
            }
            long legacy = Long.parseLong(parts[0]);
            return new SyncCursor(legacy, legacy, 0L);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private record SyncCursor(long eventStream, long toDeviceAck, long ephemeralSeq) {}

    private record TimelineBatch(List<Map<String, Object>> events, boolean limited, long prevBatch) {}

    private record PendingJoinedRoom(
            List<Map<String, Object>> stateEvents,
            List<Map<String, Object>> timelineEvents,
            boolean limited,
            long prevBatch,
            List<Map<String, Object>> ephemeralEvents,
            List<Map<String, Object>> roomAccountData,
            Map<String, Object> summary
    ) {}

    private record ParsedFilter(
            int timelineLimit,
            boolean lazyLoadMembers,
            boolean includePresence,
            boolean includeAccountData,
            boolean includeRoomEphemeral,
            boolean includeRoomAccountData
    ) {}

    private record SyncResult(boolean hasUpdates, Map<String, Object> body, KeyService.DeviceKeyCounts keyCounts) {}
}
