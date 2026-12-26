package com.enterprise.matrix.service;

import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixProperties;
import com.hazelcast.core.HazelcastInstance;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class ClusterSupportTest {

    private ClusterSupport cluster;

    @BeforeEach
    void setUp() {
        ObjectProvider<HazelcastInstance> emptyProvider = new ObjectProvider<>() {
            @Override
            public HazelcastInstance getObject() {
                return null;
            }

            @Override
            public HazelcastInstance getObject(Object... args) {
                return null;
            }

            @Override
            public HazelcastInstance getIfAvailable() {
                return null;
            }

            @Override
            public HazelcastInstance getIfUnique() {
                return null;
            }
        };
        MatrixProperties props = new MatrixProperties(
                "im.local", "http://localhost:8008", "./data/media",
                30_000L, 604_800_000L, 52_428_800L, 524_288_000L, 0,
                false, false, null, null, null, null, null
        );
        cluster = new ClusterSupport(emptyProvider, props);
    }

    @Test
    void atomicTypingPreservesConcurrentUsersAndSweepsExpired() {
        long t0 = 10_000L;
        assertTrue(cluster.updateTypingEntry(HazelcastConfig.MAP_TYPING, "!r1:im.local", "@alice:im.local", true, t0 + 30_000, t0, 120));
        assertTrue(cluster.updateTypingEntry(HazelcastConfig.MAP_TYPING, "!r1:im.local", "@bob:im.local", true, t0 + 35_000, t0 + 1000, 120));

        // Refreshing Alice should not lose Bob and should not flag changed
        assertFalse(cluster.updateTypingEntry(HazelcastConfig.MAP_TYPING, "!r1:im.local", "@alice:im.local", true, t0 + 60_000, t0 + 2000, 120));

        Map<String, Long> active = ClusterSupport.parseTypingEntries(cluster.getString(HazelcastConfig.MAP_TYPING, "!r1:im.local"));
        assertEquals(2, active.size());
        assertTrue(active.containsKey("@alice:im.local"));
        assertTrue(active.containsKey("@bob:im.local"));

        // Sweep after Bob expires (t0 + 40_000) -> only Alice remains
        Set<String> changed = cluster.cleanupExpiredTypingEntries(HazelcastConfig.MAP_TYPING, t0 + 40_000, 120);
        assertTrue(changed.contains("!r1:im.local"));

        Map<String, Long> remaining = ClusterSupport.parseTypingEntries(cluster.getString(HazelcastConfig.MAP_TYPING, "!r1:im.local"));
        assertEquals(1, remaining.size());
        assertTrue(remaining.containsKey("@alice:im.local"));
    }

    @Test
    void epochFenceRejectsStaleCacheBackfill() {
        String roomId = "!roomA:im.local";
        // Cold miss -> observed epoch 0
        long observedEpoch = ClusterSupport.parseVersionedEpoch(cluster.getString(HazelcastConfig.MAP_ROOM_STATE, roomId));
        assertEquals(0L, observedEpoch);

        // Concurrent writer commits state update and bumps epoch -> empty tombstone
        long bumped = cluster.bumpVersionedEpoch(HazelcastConfig.MAP_ROOM_STATE, roomId, 600);
        assertEquals(1L, bumped);

        // Stale reader tries to backfill with epoch 0 -> MUST be rejected
        assertFalse(cluster.putVersionedIfEpochMatches(HazelcastConfig.MAP_ROOM_STATE, roomId, 0L, "[{\"old\":true}]", 600));
        assertNull(ClusterSupport.extractVersionedPayload(cluster.getString(HazelcastConfig.MAP_ROOM_STATE, roomId)));

        // Fresh reader observing epoch 1 succeeds
        assertTrue(cluster.putVersionedIfEpochMatches(HazelcastConfig.MAP_ROOM_STATE, roomId, 1L, "[{\"fresh\":true}]", 600));
        assertEquals("[{\"fresh\":true}]", ClusterSupport.extractVersionedPayload(cluster.getString(HazelcastConfig.MAP_ROOM_STATE, roomId)));
    }

    @Test
    void rateLimiterAndAccountLockoutEnforceThresholds() {
        long now = 100_000L;
        assertEquals(0L, cluster.tryConsumeRateLimit(HazelcastConfig.MAP_RATE_LIMIT, "login:1.2.3.4", 2, 60_000L, now));
        assertEquals(0L, cluster.tryConsumeRateLimit(HazelcastConfig.MAP_RATE_LIMIT, "login:1.2.3.4", 2, 60_000L, now + 1000));
        long retryAfter = cluster.tryConsumeRateLimit(HazelcastConfig.MAP_RATE_LIMIT, "login:1.2.3.4", 2, 60_000L, now + 2000);
        assertTrue(retryAfter > 0L);

        // Lockout after 3 failures
        assertEquals(0L, cluster.recordFailedAttempt(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local", 3, 900_000L, now));
        assertEquals(0L, cluster.recordFailedAttempt(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local", 3, 900_000L, now + 1000));
        long lockedMs = cluster.recordFailedAttempt(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local", 3, 900_000L, now + 2000);
        assertTrue(lockedMs > 0L);
        assertTrue(cluster.getLockoutRemainingMs(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local", now + 3000) > 0L);

        // Clear lockout
        cluster.removeKey(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local");
        assertEquals(0L, cluster.getLockoutRemainingMs(HazelcastConfig.MAP_LOGIN_FAILURES, "@bob:im.local", now + 4000));
    }

    @Test
    void monotonicSequenceNeverRegresses() {
        long s1 = cluster.nextMonotonicSeq("ephemeral_seq");
        long s2 = cluster.nextMonotonicSeq("ephemeral_seq");
        assertEquals(1L, s1);
        assertEquals(2L, s2);
        assertEquals(2L, cluster.currentMonotonicSeq("ephemeral_seq"));

        cluster.putLongMax(HazelcastConfig.MAP_ROOM_TYPING_SEQ, "!r1:im.local", 10L, 60);
        cluster.putLongMax(HazelcastConfig.MAP_ROOM_TYPING_SEQ, "!r1:im.local", 5L, 60);
        assertEquals(10L, cluster.getLongOrDefault(HazelcastConfig.MAP_ROOM_TYPING_SEQ, "!r1:im.local", 0L));
    }
}
