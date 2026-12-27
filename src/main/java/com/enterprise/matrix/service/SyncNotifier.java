package com.enterprise.matrix.service;

import com.enterprise.matrix.config.HazelcastConfig;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Coordinates HTTP long-polling wakeups for /_matrix/client/v3/sync across a single node
 * or a multi-node Hazelcast cluster.
 * - Same-node waiters are woken directly with zero network hop.
 * - Remote cluster nodes receive compact JSON wakeup signals via Hazelcast ITopic.
 * - All notifications are deferred until the surrounding DB transaction commits.
 */
@Component
public class SyncNotifier {

    private static final Logger log = LoggerFactory.getLogger(SyncNotifier.class);

    private final ClusterSupport cluster;
    private final JsonMapper jsonMapper;
    private final MatrixMetrics metrics;

    private final ConcurrentHashMap<String, Set<Runnable>> userWaiters = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, Set<Runnable>> deviceWaiters = new ConcurrentHashMap<>();
    private final ExecutorService wakeupExecutor = Executors.newVirtualThreadPerTaskExecutor();

    @PreDestroy
    public void shutdown() {
        wakeupExecutor.close();
    }

    public SyncNotifier(ClusterSupport cluster, JsonMapper jsonMapper, MatrixMetrics metrics) {
        this.cluster = cluster;
        this.jsonMapper = jsonMapper;
        this.metrics = metrics;
    }

    public int activeWaiterCount() {
        int total = 0;
        for (Set<Runnable> set : deviceWaiters.values()) {
            total += set.size();
        }
        return total;
    }

    @PostConstruct
    public void initClusterListener() {
        metrics.registerActiveSyncGauge(this::activeWaiterCount);
        if (!cluster.isClustered()) {
            return;
        }
        cluster.subscribeTopic(HazelcastConfig.TOPIC_SYNC_WAKEUP, this::handleRemoteWakeup);
        log.info("SyncNotifier subscribed to Hazelcast topic [{}] on node [{}]",
                HazelcastConfig.TOPIC_SYNC_WAKEUP, cluster.localNodeId());
    }

    public void register(String userId, String deviceId, Runnable wakeup) {
        userWaiters.computeIfAbsent(userId, k -> ConcurrentHashMap.newKeySet()).add(wakeup);
        String devKey = userId + "|" + deviceId;
        deviceWaiters.computeIfAbsent(devKey, k -> ConcurrentHashMap.newKeySet()).add(wakeup);
    }

    public void unregister(String userId, String deviceId, Runnable wakeup) {
        userWaiters.computeIfPresent(userId, (k, set) -> {
            set.remove(wakeup);
            return set.isEmpty() ? null : set;
        });
        String devKey = userId + "|" + deviceId;
        deviceWaiters.computeIfPresent(devKey, (k, set) -> {
            set.remove(wakeup);
            return set.isEmpty() ? null : set;
        });
    }

    public void notifyUsersAfterCommit(Collection<String> userIds) {
        if (userIds == null || userIds.isEmpty()) return;
        Set<String> snapshot = Set.copyOf(userIds);
        afterCommit(() -> {
            wakeLocalUsers(snapshot);
            publishRemoteWakeup("U", snapshot);
        });
    }

    public void notifyDeviceAfterCommit(String userId, String deviceId) {
        notifyDevicesAfterCommit(Set.of(userId + "|" + deviceId));
    }

    public void notifyDevicesAfterCommit(Collection<String> userDeviceKeys) {
        if (userDeviceKeys == null || userDeviceKeys.isEmpty()) return;
        Set<String> snapshot = Set.copyOf(userDeviceKeys);
        afterCommit(() -> {
            wakeLocalDevices(snapshot);
            publishRemoteWakeup("D", snapshot);
        });
    }

    public void afterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        } else {
            action.run();
        }
    }

    private void wakeLocalUsers(Collection<String> userIds) {
        for (String userId : userIds) {
            Set<Runnable> waiters = userWaiters.get(userId);
            if (waiters != null) {
                for (Runnable r : waiters) {
                    dispatchWakeup(r);
                }
            }
        }
    }

    private void wakeLocalDevices(Collection<String> deviceKeys) {
        for (String key : deviceKeys) {
            Set<Runnable> waiters = deviceWaiters.get(key);
            if (waiters != null) {
                for (Runnable r : waiters) {
                    dispatchWakeup(r);
                }
            }
        }
    }

    private void dispatchWakeup(Runnable r) {
        wakeupExecutor.execute(() -> {
            try {
                r.run();
            } catch (Exception e) {
                log.warn("Error running sync wakeup callback: {}", e.getMessage());
            }
        });
    }

    private void publishRemoteWakeup(String kind, Set<String> ids) {
        if (!cluster.isClustered() || ids.isEmpty()) return;
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("origin", cluster.localNodeId());
            payload.put("kind", kind);
            payload.put("ids", ids);
            cluster.publishTopic(HazelcastConfig.TOPIC_SYNC_WAKEUP, jsonMapper.writeValueAsString(payload));
        } catch (Exception e) {
            log.warn("Failed to publish Hazelcast sync wakeup: {}", e.getMessage());
        }
    }

    private void handleRemoteWakeup(String rawJson) {
        try {
            JsonNode node = jsonMapper.readTree(rawJson);
            String origin = node.path("origin").asString("");
            if (cluster.localNodeId().equals(origin)) {
                return; // Already delivered locally with zero latency
            }
            String kind = node.path("kind").asString("");
            JsonNode idsNode = node.path("ids");
            if (!idsNode.isArray() || idsNode.isEmpty()) return;

            Set<String> ids = new java.util.HashSet<>();
            for (JsonNode id : idsNode) {
                String val = id.asString("");
                if (!val.isBlank()) ids.add(val);
            }
            if ("U".equals(kind)) {
                wakeLocalUsers(ids);
            } else if ("D".equals(kind)) {
                wakeLocalDevices(ids);
            }
        } catch (Exception e) {
            log.warn("Failed to process remote sync wakeup: {}", e.getMessage());
        }
    }
}
