package com.enterprise.matrix.service;

import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixProperties;
import com.hazelcast.cluster.Member;
import com.hazelcast.core.HazelcastInstance;
import com.hazelcast.map.EntryProcessor;
import com.hazelcast.map.ExtendedMapEntry;
import com.hazelcast.map.IMap;
import com.hazelcast.topic.ITopic;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;

/**
 * Provides unified cluster primitives backed by embedded Hazelcast IMap / ITopic
 * with partition-atomic EntryProcessors (eliminating CAS spin loops, typing RMW lost updates,
 * and room-state cache stale backfill races), plus transparent single-node in-memory fallback
 * when matrix.cluster.mode=local.
 */
@Component
public class ClusterSupport {

    private final HazelcastInstance hazelcast;
    private final String localNodeId;
    private final int localMaxEntries;

    // Local fallback stores used only when hazelcast == null
    private final ConcurrentHashMap<String, ConcurrentHashMap<String, LocalEntry>> localMaps = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AtomicLong> localCounters = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Long> localLeases = new ConcurrentHashMap<>();

    public ClusterSupport(ObjectProvider<HazelcastInstance> hazelcastProvider, MatrixProperties props) {
        this.hazelcast = hazelcastProvider.getIfAvailable();
        this.localMaxEntries = props.cache().roomStateMaxSize();
        this.localNodeId = (this.hazelcast != null)
                ? this.hazelcast.getCluster().getLocalMember().getUuid().toString()
                : "local-" + UUID.randomUUID().toString().substring(0, 8);
    }

    public boolean isClustered() {
        return hazelcast != null;
    }

    public String localNodeId() {
        return localNodeId;
    }

    public boolean isClusterLeader() {
        if (hazelcast == null) return true;
        Set<Member> members = hazelcast.getCluster().getMembers();
        if (members.isEmpty()) return true;
        return members.iterator().next().localMember();
    }

    public boolean tryAcquireLease(String leaseKey, long ttlSeconds) {
        if (hazelcast != null) {
            IMap<String, String> locks = hazelcast.getMap(HazelcastConfig.MAP_MAINTENANCE_LOCKS);
            return locks.putIfAbsent(leaseKey, localNodeId, ttlSeconds, TimeUnit.SECONDS) == null;
        }
        long now = System.currentTimeMillis();
        long expiresAt = now + ttlSeconds * 1000L;
        boolean[] acquired = {false};
        localLeases.compute(leaseKey, (k, cur) -> {
            if (cur == null || cur <= now) {
                acquired[0] = true;
                return expiresAt;
            }
            return cur;
        });
        return acquired[0];
    }

    // ==================== Monotonic Distributed Counter (#4: zero-spin EntryProcessor) ====================

    public long nextMonotonicSeq(String counterName) {
        if (hazelcast == null) {
            return localCounters.computeIfAbsent(counterName, k -> new AtomicLong(0)).incrementAndGet();
        }
        IMap<String, Long> counters = hazelcast.getMap(HazelcastConfig.MAP_COUNTERS);
        Long next = counters.executeOnKey(counterName, IncrementLongProcessor.INSTANCE);
        return next == null ? 1L : next;
    }

    public long currentMonotonicSeq(String counterName) {
        if (hazelcast == null) {
            AtomicLong al = localCounters.get(counterName);
            return al == null ? 0L : al.get();
        }
        IMap<String, Long> counters = hazelcast.getMap(HazelcastConfig.MAP_COUNTERS);
        Long cur = counters.get(counterName);
        return cur == null ? 0L : cur;
    }

    // ==================== Atomic Typing Operations (#1: EntryProcessor) ====================

    /**
     * Atomically updates a single user's typing status within a room on the partition owner thread,
     * pruning expired users in the same step. Returns true if the active typing set changed.
     */
    public boolean updateTypingEntry(
            String mapName,
            String roomId,
            String userId,
            boolean typing,
            long expireAtMs,
            long nowMs,
            long ttlSeconds
    ) {
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Boolean changed = map.executeOnKey(
                    roomId,
                    new TypingUpdateProcessor(userId, typing, expireAtMs, nowMs, ttlSeconds)
            );
            return Boolean.TRUE.equals(changed);
        }

        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        boolean[] changed = {false};
        map.compute(roomId, (k, existing) -> {
            long wallNow = System.currentTimeMillis();
            String raw = (existing == null || existing.isExpired(wallNow)) ? null : existing.value();
            TypingMutation mutation = applyTypingUpdate(raw, userId, typing, expireAtMs, nowMs);
            changed[0] = mutation.changed();
            if (mutation.newValue() == null) {
                return null;
            }
            long exp = ttlSeconds > 0 ? wallNow + ttlSeconds * 1000L : 0L;
            return new LocalEntry(mutation.newValue(), exp);
        });
        return changed[0];
    }

    /**
     * Atomically sweeps expired typing users across all rooms in parallel on partition owner threads.
     * Returns the set of roomIds whose active typing list actually changed.
     */
    public Set<String> cleanupExpiredTypingEntries(String mapName, long nowMs, long ttlSeconds) {
        Set<String> changedRooms = new LinkedHashSet<>();
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Map<String, Boolean> results = map.executeOnEntries(new TypingCleanupProcessor(nowMs, ttlSeconds));
            results.forEach((rid, changed) -> {
                if (Boolean.TRUE.equals(changed)) {
                    changedRooms.add(rid);
                }
            });
            return changedRooms;
        }

        ConcurrentHashMap<String, LocalEntry> map = localMaps.get(mapName);
        if (map == null || map.isEmpty()) {
            return changedRooms;
        }
        for (String roomId : new ArrayList<>(map.keySet())) {
            boolean[] changed = {false};
            map.computeIfPresent(roomId, (k, existing) -> {
                long wallNow = System.currentTimeMillis();
                String raw = existing.isExpired(wallNow) ? null : existing.value();
                if (raw == null) {
                    changed[0] = true;
                    return null;
                }
                TypingMutation mutation = applyTypingCleanup(raw, nowMs);
                changed[0] = mutation.changed();
                if (!mutation.changed()) {
                    return existing;
                }
                if (mutation.newValue() == null) {
                    return null;
                }
                long exp = ttlSeconds > 0 ? wallNow + ttlSeconds * 1000L : 0L;
                return new LocalEntry(mutation.newValue(), exp);
            });
            if (changed[0]) {
                changedRooms.add(roomId);
            }
        }
        return changedRooms;
    }

    // ==================== Epoch-Fenced Cache Operations (#2: EntryProcessor) ====================

    /**
     * Atomically increments the epoch of a versioned cache entry and clears its payload (tombstone),
     * fencing out any in-flight DB reads that started before this invalidation.
     */
    public long bumpVersionedEpoch(String mapName, String key, long tombstoneTtlSeconds) {
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Long epoch = map.executeOnKey(key, new VersionedEpochBumpProcessor(tombstoneTtlSeconds));
            return epoch == null ? 1L : epoch;
        }

        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        long now = System.currentTimeMillis();
        long[] newEpoch = {1L};
        map.compute(key, (k, existing) -> {
            String raw = (existing == null || existing.isExpired(now)) ? null : existing.value();
            long next = parseVersionedEpoch(raw) + 1L;
            newEpoch[0] = next;
            long exp = tombstoneTtlSeconds > 0 ? now + tombstoneTtlSeconds * 1000L : 0L;
            return new LocalEntry(next + "\n", exp);
        });
        return newEpoch[0];
    }

    /**
     * Atomically writes payload into a versioned cache entry ONLY if the entry's epoch still matches
     * expectedEpoch and it has not already been populated or invalidated by a newer writer.
     */
    public boolean putVersionedIfEpochMatches(
            String mapName,
            String key,
            long expectedEpoch,
            String payload,
            long ttlSeconds
    ) {
        if (payload == null) return false;
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Boolean written = map.executeOnKey(
                    key,
                    new VersionedConditionalPutProcessor(expectedEpoch, payload, ttlSeconds)
            );
            return Boolean.TRUE.equals(written);
        }

        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        ensureLocalCapacity(map);
        long now = System.currentTimeMillis();
        boolean[] written = {false};
        map.compute(key, (k, existing) -> {
            String raw = (existing == null || existing.isExpired(now)) ? null : existing.value();
            if (!canWriteVersioned(raw, expectedEpoch)) {
                return existing != null && existing.isExpired(now) ? null : existing;
            }
            written[0] = true;
            long exp = ttlSeconds > 0 ? now + ttlSeconds * 1000L : 0L;
            return new LocalEntry(expectedEpoch + "\n" + payload, exp);
        });
        return written[0];
    }

    // ==================== Atomic Rate Limiting & Account Lockout ====================

    /**
     * Atomically consumes one slot in a fixed-window rate limiter on the partition owner.
     * Returns 0 if allowed, or remaining wait time in milliseconds (> 0) if limit exceeded.
     */
    public long tryConsumeRateLimit(String mapName, String key, int maxRequests, long windowMs, long nowMs) {
        long ttlSeconds = Math.max(10L, (windowMs / 1000L) + 10L);
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Long waitMs = map.executeOnKey(key, new RateLimitProcessor(maxRequests, windowMs, nowMs, ttlSeconds));
            return waitMs == null ? 0L : waitMs;
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        ensureLocalCapacity(map);
        long[] waitMs = {0L};
        map.compute(key, (k, existing) -> {
            long wallNow = System.currentTimeMillis();
            String raw = (existing == null || existing.isExpired(wallNow)) ? null : existing.value();
            RateLimitResult res = applyRateLimit(raw, maxRequests, windowMs, nowMs);
            waitMs[0] = res.retryAfterMs();
            long exp = wallNow + ttlSeconds * 1000L;
            return new LocalEntry(res.newValue(), exp);
        });
        return waitMs[0];
    }

    /**
     * Checks whether a user account is currently locked due to repeated login failures.
     * Returns remaining lockout milliseconds (> 0) if locked, or 0 if not locked.
     */
    public long getLockoutRemainingMs(String mapName, String key, long nowMs) {
        String raw = getString(mapName, key);
        long lockUntil = parseFailureLockUntil(raw);
        return lockUntil > nowMs ? (lockUntil - nowMs) : 0L;
    }

    /**
     * Atomically records a failed login attempt for an account.
     * Returns remaining lockout milliseconds (> 0) if this failure triggered a lockout, or 0 otherwise.
     */
    public long recordFailedAttempt(
            String mapName,
            String key,
            int maxAttempts,
            long lockoutMs,
            long nowMs
    ) {
        long ttlSeconds = Math.max(60L, (lockoutMs / 1000L) + 60L);
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            Long lockMs = map.executeOnKey(key, new FailureLockoutProcessor(maxAttempts, lockoutMs, nowMs, ttlSeconds));
            return lockMs == null ? 0L : lockMs;
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        ensureLocalCapacity(map);
        long[] remainingLock = {0L};
        map.compute(key, (k, existing) -> {
            long wallNow = System.currentTimeMillis();
            String raw = (existing == null || existing.isExpired(wallNow)) ? null : existing.value();
            RateLimitResult res = applyFailureLockout(raw, maxAttempts, lockoutMs, nowMs);
            remainingLock[0] = res.retryAfterMs();
            long exp = wallNow + ttlSeconds * 1000L;
            return new LocalEntry(res.newValue(), exp);
        });
        return remainingLock[0];
    }

    // ==================== Distributed String Maps ====================

    public String getString(String mapName, String key) {
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            return map.get(key);
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.get(mapName);
        if (map == null) return null;
        LocalEntry entry = map.get(key);
        if (entry == null) return null;
        if (entry.isExpired(System.currentTimeMillis())) {
            map.remove(key, entry);
            return null;
        }
        return entry.value();
    }

    public Map<String, String> getAllStrings(String mapName, Collection<String> keys) {
        if (keys == null || keys.isEmpty()) return Map.of();
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            return map.getAll(new HashSet<>(keys));
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.get(mapName);
        if (map == null) return Map.of();
        long now = System.currentTimeMillis();
        Map<String, String> result = new LinkedHashMap<>();
        for (String k : keys) {
            LocalEntry entry = map.get(k);
            if (entry != null) {
                if (entry.isExpired(now)) {
                    map.remove(k, entry);
                } else {
                    result.put(k, entry.value());
                }
            }
        }
        return result;
    }

    public void putString(String mapName, String key, String value, long ttlSeconds) {
        if (hazelcast != null) {
            IMap<String, String> map = hazelcast.getMap(mapName);
            if (ttlSeconds > 0) {
                map.set(key, value, ttlSeconds, TimeUnit.SECONDS);
            } else {
                map.set(key, value);
            }
            return;
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        ensureLocalCapacity(map);
        long exp = ttlSeconds > 0 ? System.currentTimeMillis() + ttlSeconds * 1000L : 0L;
        map.put(key, new LocalEntry(value, exp));
    }

    public void removeKey(String mapName, String key) {
        if (hazelcast != null) {
            hazelcast.getMap(mapName).delete(key);
            return;
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.get(mapName);
        if (map != null) map.remove(key);
    }

    public Set<String> keySet(String mapName) {
        if (hazelcast != null) {
            IMap<String, ?> map = hazelcast.getMap(mapName);
            return new HashSet<>(map.keySet());
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.get(mapName);
        return map == null ? Set.of() : new HashSet<>(map.keySet());
    }

    // ==================== Distributed Long Maps ====================

    public long getLongOrDefault(String mapName, String key, long defaultVal) {
        if (hazelcast != null) {
            IMap<String, Long> map = hazelcast.getMap(mapName);
            Long val = map.get(key);
            return val == null ? defaultVal : val;
        }
        String raw = getString(mapName, key);
        if (raw == null) return defaultVal;
        try {
            return Long.parseLong(raw);
        } catch (NumberFormatException e) {
            return defaultVal;
        }
    }

    public Map<String, Long> getAllLongs(String mapName, Collection<String> keys) {
        if (keys == null || keys.isEmpty()) return Map.of();
        if (hazelcast != null) {
            IMap<String, Long> map = hazelcast.getMap(mapName);
            return map.getAll(new HashSet<>(keys));
        }
        Map<String, String> raw = getAllStrings(mapName, keys);
        Map<String, Long> out = new LinkedHashMap<>();
        raw.forEach((k, v) -> {
            try {
                out.put(k, Long.parseLong(v));
            } catch (NumberFormatException ignored) {
            }
        });
        return out;
    }

    public void putLong(String mapName, String key, long value, long ttlSeconds) {
        if (hazelcast != null) {
            IMap<String, Long> map = hazelcast.getMap(mapName);
            if (ttlSeconds > 0) {
                map.set(key, value, ttlSeconds, TimeUnit.SECONDS);
            } else {
                map.set(key, value);
            }
            return;
        }
        putString(mapName, key, String.valueOf(value), ttlSeconds);
    }

    /**
     * Atomically updates key to max(current, candidate) so monotonic per-room sequence markers
     * can never regress under concurrent updates across cluster nodes.
     */
    public void putLongMax(String mapName, String key, long candidate, long ttlSeconds) {
        if (hazelcast != null) {
            IMap<String, Long> map = hazelcast.getMap(mapName);
            map.executeOnKey(key, new MaxLongProcessor(candidate, ttlSeconds));
            return;
        }
        ConcurrentHashMap<String, LocalEntry> map = localMaps.computeIfAbsent(mapName, k -> new ConcurrentHashMap<>());
        long now = System.currentTimeMillis();
        map.compute(key, (k, existing) -> {
            long cur = 0L;
            if (existing != null && !existing.isExpired(now)) {
                try {
                    cur = Long.parseLong(existing.value());
                } catch (NumberFormatException ignored) {
                }
            }
            if (candidate <= cur && existing != null && !existing.isExpired(now)) {
                return existing;
            }
            long exp = ttlSeconds > 0 ? now + ttlSeconds * 1000L : 0L;
            return new LocalEntry(String.valueOf(Math.max(cur, candidate)), exp);
        });
    }

    // ==================== Distributed Pub/Sub Topic ====================

    public void publishTopic(String topicName, String message) {
        if (hazelcast != null) {
            ITopic<String> topic = hazelcast.getTopic(topicName);
            topic.publish(message);
        }
    }

    public void subscribeTopic(String topicName, Consumer<String> listener) {
        if (hazelcast != null) {
            ITopic<String> topic = hazelcast.getTopic(topicName);
            topic.addMessageListener(msg -> listener.accept(msg.getMessageObject()));
        }
    }

    // ==================== Shared Codecs (Zero-Dependency for Partition Threads) ====================

    public static Map<String, Long> parseTypingEntries(String raw) {
        Map<String, Long> map = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) {
            return map;
        }
        int start = 0;
        int len = raw.length();
        while (start < len) {
            int nl = raw.indexOf('\n', start);
            int end = (nl == -1) ? len : nl;
            if (end > start) {
                int tab = raw.indexOf('\t', start);
                if (tab > start && tab < end) {
                    String uid = raw.substring(start, tab);
                    try {
                        long exp = Long.parseLong(raw.substring(tab + 1, end));
                        map.put(uid, exp);
                    } catch (NumberFormatException ignored) {
                    }
                }
            }
            if (nl == -1) break;
            start = nl + 1;
        }
        return map;
    }

    public static String encodeTypingEntries(Map<String, Long> map) {
        if (map == null || map.isEmpty()) {
            return null;
        }
        StringBuilder sb = new StringBuilder(map.size() * 40);
        boolean first = true;
        for (Map.Entry<String, Long> e : map.entrySet()) {
            if (!first) sb.append('\n');
            first = false;
            sb.append(e.getKey()).append('\t').append(e.getValue());
        }
        return sb.toString();
    }

    public static long parseVersionedEpoch(String raw) {
        if (raw == null || raw.isEmpty()) {
            return 0L;
        }
        int nl = raw.indexOf('\n');
        if (nl <= 0) {
            return 0L;
        }
        try {
            return Long.parseLong(raw.substring(0, nl));
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    public static String extractVersionedPayload(String raw) {
        if (raw == null || raw.isEmpty()) {
            return null;
        }
        int nl = raw.indexOf('\n');
        if (nl <= 0 || nl + 1 >= raw.length()) {
            return null;
        }
        // Verify epoch prefix is valid numeric (ignores legacy unversioned JSON entries)
        try {
            Long.parseLong(raw.substring(0, nl));
        } catch (NumberFormatException e) {
            return null;
        }
        return raw.substring(nl + 1);
    }

    private static boolean canWriteVersioned(String currentRaw, long expectedEpoch) {
        if (currentRaw == null || currentRaw.isEmpty()) {
            return expectedEpoch == 0L;
        }
        int nl = currentRaw.indexOf('\n');
        if (nl <= 0) {
            // Legacy unversioned entry can be overwritten only by an epoch-0 loader
            return expectedEpoch == 0L;
        }
        long currentEpoch;
        try {
            currentEpoch = Long.parseLong(currentRaw.substring(0, nl));
        } catch (NumberFormatException e) {
            return expectedEpoch == 0L;
        }
        boolean currentlyEmptyTombstone = (nl + 1 >= currentRaw.length());
        return currentEpoch == expectedEpoch && currentlyEmptyTombstone;
    }

    private static TypingMutation applyTypingUpdate(
            String existingRaw, String userId, boolean typing, long expireAtMs, long nowMs
    ) {
        Map<String, Long> parsed = parseTypingEntries(existingRaw);
        Map<String, Long> active = new LinkedHashMap<>();
        boolean anyExpired = false;
        for (Map.Entry<String, Long> e : parsed.entrySet()) {
            if (e.getValue() > nowMs) {
                active.put(e.getKey(), e.getValue());
            } else {
                anyExpired = true;
            }
        }

        boolean changed;
        if (typing) {
            boolean wasActive = active.containsKey(userId);
            active.put(userId, expireAtMs);
            changed = !wasActive || anyExpired;
        } else {
            boolean wasActive = active.remove(userId) != null;
            changed = wasActive || anyExpired;
        }

        return new TypingMutation(changed, encodeTypingEntries(active));
    }

    private static TypingMutation applyTypingCleanup(String existingRaw, long nowMs) {
        Map<String, Long> parsed = parseTypingEntries(existingRaw);
        if (parsed.isEmpty()) {
            return new TypingMutation(existingRaw != null && !existingRaw.isEmpty(), null);
        }
        Map<String, Long> active = new LinkedHashMap<>();
        boolean anyExpired = false;
        for (Map.Entry<String, Long> e : parsed.entrySet()) {
            if (e.getValue() > nowMs) {
                active.put(e.getKey(), e.getValue());
            } else {
                anyExpired = true;
            }
        }
        if (!anyExpired) {
            return new TypingMutation(false, existingRaw);
        }
        return new TypingMutation(true, encodeTypingEntries(active));
    }

    private static <K, V> void setWithOptionalTtl(Map.Entry<K, V> entry, V value, long ttlSeconds) {
        if (value == null) {
            entry.setValue(null);
            return;
        }
        if (ttlSeconds > 0 && entry instanceof ExtendedMapEntry<K, V> ext) {
            ext.setValue(value, ttlSeconds, TimeUnit.SECONDS);
        } else {
            entry.setValue(value);
        }
    }

    private void ensureLocalCapacity(ConcurrentHashMap<String, LocalEntry> map) {
        if (map.size() >= localMaxEntries) {
            evictExpiredLocal(map);
            if (map.size() >= localMaxEntries) {
                Iterator<String> it = map.keySet().iterator();
                int drop = Math.max(1, localMaxEntries / 10);
                while (it.hasNext() && drop-- > 0) {
                    it.next();
                    it.remove();
                }
            }
        }
    }

    private void evictExpiredLocal(ConcurrentHashMap<String, LocalEntry> map) {
        long now = System.currentTimeMillis();
        map.entrySet().removeIf(e -> e.getValue().isExpired(now));
    }

    private record LocalEntry(String value, long expiresAtMs) {
        boolean isExpired(long now) {
            return expiresAtMs > 0 && expiresAtMs <= now;
        }
    }

    private record TypingMutation(boolean changed, String newValue) {}

    // ==================== Hazelcast EntryProcessors (Static & Serializable) ====================

    public static final class IncrementLongProcessor implements EntryProcessor<String, Long, Long> {
        private static final long serialVersionUID = 1L;
        static final IncrementLongProcessor INSTANCE = new IncrementLongProcessor();

        @Override
        public Long process(Map.Entry<String, Long> entry) {
            Long cur = entry.getValue();
            long next = (cur == null ? 0L : cur) + 1L;
            entry.setValue(next);
            return next;
        }
    }

    public static final class MaxLongProcessor implements EntryProcessor<String, Long, Long> {
        private static final long serialVersionUID = 1L;
        private final long candidate;
        private final long ttlSeconds;

        public MaxLongProcessor(long candidate, long ttlSeconds) {
            this.candidate = candidate;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Long process(Map.Entry<String, Long> entry) {
            Long cur = entry.getValue();
            if (cur == null || candidate > cur) {
                setWithOptionalTtl(entry, candidate, ttlSeconds);
                return candidate;
            }
            return cur;
        }
    }

    public static final class TypingUpdateProcessor implements EntryProcessor<String, String, Boolean> {
        private static final long serialVersionUID = 1L;
        private final String userId;
        private final boolean typing;
        private final long expireAtMs;
        private final long nowMs;
        private final long ttlSeconds;

        public TypingUpdateProcessor(String userId, boolean typing, long expireAtMs, long nowMs, long ttlSeconds) {
            this.userId = userId;
            this.typing = typing;
            this.expireAtMs = expireAtMs;
            this.nowMs = nowMs;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Boolean process(Map.Entry<String, String> entry) {
            TypingMutation mutation = applyTypingUpdate(entry.getValue(), userId, typing, expireAtMs, nowMs);
            setWithOptionalTtl(entry, mutation.newValue(), ttlSeconds);
            return mutation.changed();
        }
    }

    public static final class TypingCleanupProcessor implements EntryProcessor<String, String, Boolean> {
        private static final long serialVersionUID = 1L;
        private final long nowMs;
        private final long ttlSeconds;

        public TypingCleanupProcessor(long nowMs, long ttlSeconds) {
            this.nowMs = nowMs;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Boolean process(Map.Entry<String, String> entry) {
            String cur = entry.getValue();
            if (cur == null) {
                return Boolean.FALSE;
            }
            TypingMutation mutation = applyTypingCleanup(cur, nowMs);
            if (!mutation.changed()) {
                return Boolean.FALSE;
            }
            setWithOptionalTtl(entry, mutation.newValue(), ttlSeconds);
            return Boolean.TRUE;
        }
    }

    public static final class VersionedEpochBumpProcessor implements EntryProcessor<String, String, Long> {
        private static final long serialVersionUID = 1L;
        private final long ttlSeconds;

        public VersionedEpochBumpProcessor(long ttlSeconds) {
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Long process(Map.Entry<String, String> entry) {
            long nextEpoch = parseVersionedEpoch(entry.getValue()) + 1L;
            setWithOptionalTtl(entry, nextEpoch + "\n", ttlSeconds);
            return nextEpoch;
        }
    }

    public static final class VersionedConditionalPutProcessor implements EntryProcessor<String, String, Boolean> {
        private static final long serialVersionUID = 1L;
        private final long expectedEpoch;
        private final String payload;
        private final long ttlSeconds;

        public VersionedConditionalPutProcessor(long expectedEpoch, String payload, long ttlSeconds) {
            this.expectedEpoch = expectedEpoch;
            this.payload = payload;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Boolean process(Map.Entry<String, String> entry) {
            if (!canWriteVersioned(entry.getValue(), expectedEpoch)) {
                return Boolean.FALSE;
            }
            setWithOptionalTtl(entry, expectedEpoch + "\n" + payload, ttlSeconds);
            return Boolean.TRUE;
        }
    }

    private record RateLimitResult(long retryAfterMs, String newValue) {}

    private static RateLimitResult applyRateLimit(String raw, int maxRequests, long windowMs, long nowMs) {
        long windowStart = nowMs;
        int count = 0;
        if (raw != null && !raw.isEmpty()) {
            int sep = raw.indexOf('|');
            if (sep > 0) {
                try {
                    long parsedStart = Long.parseLong(raw.substring(0, sep));
                    int parsedCount = Integer.parseInt(raw.substring(sep + 1));
                    if (nowMs - parsedStart < windowMs) {
                        windowStart = parsedStart;
                        count = parsedCount;
                    }
                } catch (NumberFormatException ignored) {
                }
            }
        }
        if (count >= maxRequests) {
            long retryMs = Math.max(1000L, windowMs - (nowMs - windowStart));
            return new RateLimitResult(retryMs, windowStart + "|" + count);
        }
        return new RateLimitResult(0L, windowStart + "|" + (count + 1));
    }

    private static long parseFailureLockUntil(String raw) {
        if (raw == null || raw.isEmpty()) return 0L;
        String[] parts = raw.split("\\|");
        if (parts.length < 3) return 0L;
        try {
            return Long.parseLong(parts[2]);
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static RateLimitResult applyFailureLockout(String raw, int maxAttempts, long lockoutMs, long nowMs) {
        long firstFailTs = nowMs;
        int failures = 0;
        long lockUntil = 0L;
        if (raw != null && !raw.isEmpty()) {
            String[] parts = raw.split("\\|");
            if (parts.length >= 3) {
                try {
                    long pFirst = Long.parseLong(parts[0]);
                    int pFail = Integer.parseInt(parts[1]);
                    long pLock = Long.parseLong(parts[2]);
                    if (pLock > nowMs) {
                        return new RateLimitResult(pLock - nowMs, raw);
                    }
                    // Reset counter if outside failure tracking window
                    if (nowMs - pFirst < lockoutMs && pLock == 0L) {
                        firstFailTs = pFirst;
                        failures = pFail;
                    }
                } catch (NumberFormatException ignored) {
                }
            }
        }
        failures++;
        if (failures >= maxAttempts) {
            lockUntil = nowMs + lockoutMs;
            return new RateLimitResult(lockoutMs, firstFailTs + "|" + failures + "|" + lockUntil);
        }
        return new RateLimitResult(0L, firstFailTs + "|" + failures + "|0");
    }

    public static final class RateLimitProcessor implements EntryProcessor<String, String, Long> {
        private static final long serialVersionUID = 1L;
        private final int maxRequests;
        private final long windowMs;
        private final long nowMs;
        private final long ttlSeconds;

        public RateLimitProcessor(int maxRequests, long windowMs, long nowMs, long ttlSeconds) {
            this.maxRequests = maxRequests;
            this.windowMs = windowMs;
            this.nowMs = nowMs;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Long process(Map.Entry<String, String> entry) {
            RateLimitResult res = applyRateLimit(entry.getValue(), maxRequests, windowMs, nowMs);
            setWithOptionalTtl(entry, res.newValue(), ttlSeconds);
            return res.retryAfterMs();
        }
    }

    public static final class FailureLockoutProcessor implements EntryProcessor<String, String, Long> {
        private static final long serialVersionUID = 1L;
        private final int maxAttempts;
        private final long lockoutMs;
        private final long nowMs;
        private final long ttlSeconds;

        public FailureLockoutProcessor(int maxAttempts, long lockoutMs, long nowMs, long ttlSeconds) {
            this.maxAttempts = maxAttempts;
            this.lockoutMs = lockoutMs;
            this.nowMs = nowMs;
            this.ttlSeconds = ttlSeconds;
        }

        @Override
        public Long process(Map.Entry<String, String> entry) {
            RateLimitResult res = applyFailureLockout(entry.getValue(), maxAttempts, lockoutMs, nowMs);
            setWithOptionalTtl(entry, res.newValue(), ttlSeconds);
            return res.retryAfterMs();
        }
    }
}
