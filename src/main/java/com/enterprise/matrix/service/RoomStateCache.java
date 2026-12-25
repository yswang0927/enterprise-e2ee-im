package com.enterprise.matrix.service;

import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.*;
import java.util.function.Function;

/**
 * Distributed room current-state cache backed by Hazelcast IMap (or bounded local TTL cache).
 * Uses epoch-fenced versioned entries ("<epoch>\n<json>") with EntryProcessor conditional backfill
 * so a stale DB read started before a concurrent state update can never overwrite the cache after
 * invalidation.
 */
@Component
public class RoomStateCache {

    private final ClusterSupport cluster;
    private final SyncNotifier syncNotifier;
    private final JsonMapper jsonMapper;
    private final int ttlSeconds;

    public RoomStateCache(
            ClusterSupport cluster,
            SyncNotifier syncNotifier,
            JsonMapper jsonMapper,
            MatrixProperties props
    ) {
        this.cluster = cluster;
        this.syncNotifier = syncNotifier;
        this.jsonMapper = jsonMapper;
        this.ttlSeconds = props.cache().roomStateTtlSeconds();
    }

    public List<Map<String, Object>> getRoomState(
            String roomId,
            Function<Collection<String>, Map<String, List<Map<String, Object>>>> dbBatchLoader
    ) {
        Map<String, List<Map<String, Object>>> map = getRoomStatesBatch(List.of(roomId), dbBatchLoader);
        return map.getOrDefault(roomId, List.of());
    }

    public Map<String, List<Map<String, Object>>> getRoomStatesBatch(
            Collection<String> roomIds,
            Function<Collection<String>, Map<String, List<Map<String, Object>>>> dbBatchLoader
    ) {
        if (roomIds == null || roomIds.isEmpty()) {
            return Map.of();
        }
        Set<String> uniqueIds = new LinkedHashSet<>(roomIds);
        Map<String, String> cachedRaw = cluster.getAllStrings(HazelcastConfig.MAP_ROOM_STATE, uniqueIds);

        Map<String, List<Map<String, Object>>> result = new LinkedHashMap<>();
        Map<String, Long> missedEpochs = new LinkedHashMap<>();

        for (String roomId : uniqueIds) {
            String raw = cachedRaw.get(roomId);
            String payload = ClusterSupport.extractVersionedPayload(raw);
            if (payload != null) {
                try {
                    result.put(roomId, deserializeStateList(payload));
                    continue;
                } catch (Exception ignored) {
                    // Fall through to DB reload on malformed entry
                }
            }
            // Record the observed epoch fence before querying the DB (0 if absent/evicted)
            missedEpochs.put(roomId, ClusterSupport.parseVersionedEpoch(raw));
        }

        if (!missedEpochs.isEmpty()) {
            Map<String, List<Map<String, Object>>> loaded = dbBatchLoader.apply(missedEpochs.keySet());
            for (Map.Entry<String, Long> miss : missedEpochs.entrySet()) {
                String roomId = miss.getKey();
                long expectedEpoch = miss.getValue();
                List<Map<String, Object>> stateEvents = loaded.getOrDefault(roomId, List.of());
                result.put(roomId, stateEvents);
                if (!stateEvents.isEmpty()) {
                    try {
                        String json = jsonMapper.writeValueAsString(stateEvents);
                        // Conditional backfill: silently rejected if a concurrent writer bumped the epoch
                        cluster.putVersionedIfEpochMatches(
                                HazelcastConfig.MAP_ROOM_STATE,
                                roomId,
                                expectedEpoch,
                                json,
                                ttlSeconds
                        );
                    } catch (Exception ignored) {
                    }
                }
            }
        }

        return result;
    }

    /**
     * Advances the room's epoch fence and clears its cached payload immediately and again after
     * DB transaction commit. Any concurrent reader that observed an older epoch will have its
     * delayed backfill rejected atomically on the partition owner.
     */
    public void evictAfterCommit(String roomId) {
        if (roomId == null || roomId.isBlank()) return;
        cluster.bumpVersionedEpoch(HazelcastConfig.MAP_ROOM_STATE, roomId, ttlSeconds);
        syncNotifier.afterCommit(() ->
                cluster.bumpVersionedEpoch(HazelcastConfig.MAP_ROOM_STATE, roomId, ttlSeconds));
    }

    private List<Map<String, Object>> deserializeStateList(String rawJson) {
        JsonNode arr = jsonMapper.readTree(rawJson);
        if (!arr.isArray()) {
            return List.of();
        }
        List<Map<String, Object>> list = new ArrayList<>(arr.size());
        for (JsonNode evNode : arr) {
            if (!evNode.isObject()) continue;
            Map<String, Object> ev = new LinkedHashMap<>();
            if (evNode.has("event_id")) ev.put("event_id", evNode.get("event_id").asString());
            if (evNode.has("room_id")) ev.put("room_id", evNode.get("room_id").asString());
            if (evNode.has("sender")) ev.put("sender", evNode.get("sender").asString());
            if (evNode.has("type")) ev.put("type", evNode.get("type").asString());
            if (evNode.has("origin_server_ts")) ev.put("origin_server_ts", evNode.get("origin_server_ts").asLong(0L));
            if (evNode.has("content")) ev.put("content", evNode.get("content"));
            if (evNode.has("state_key")) ev.put("state_key", evNode.get("state_key").asString());
            if (evNode.has("redacts")) ev.put("redacts", evNode.get("redacts").asString());
            if (evNode.has("unsigned") && evNode.get("unsigned").isObject()) {
                Map<String, Object> unsigned = new LinkedHashMap<>();
                evNode.get("unsigned").properties().forEach(e -> {
                    if ("redacted_because".equals(e.getKey())) {
                        unsigned.put(e.getKey(), e.getValue());
                    } else {
                        unsigned.put(e.getKey(), e.getValue().asString());
                    }
                });
                if (!unsigned.isEmpty()) {
                    ev.put("unsigned", unsigned);
                }
            }
            list.add(ev);
        }
        return list;
    }
}
