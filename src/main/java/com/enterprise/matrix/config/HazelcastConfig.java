package com.enterprise.matrix.config;

import com.hazelcast.config.*;
import com.hazelcast.core.Hazelcast;
import com.hazelcast.core.HazelcastInstance;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Configures an embedded Hazelcast 5.7 member for database-agnostic cluster coordination:
 * - Cross-node /sync long-polling wakeups (ITopic)
 * - Distributed room state & key-count caches (IMap with LRU + TTL)
 * - Distributed ephemeral typing & presence state (IMap)
 * - Distributed login rate limiting & brute-force lockout counters (IMap with LRU + TTL)
 * - Distributed maintenance leases so scheduled cleanup/archive runs on a single node
 */
@Configuration
public class HazelcastConfig {

    private static final Logger log = LoggerFactory.getLogger(HazelcastConfig.class);

    public static final String MAP_ROOM_STATE = "im-room-state-cache";
    public static final String MAP_KEY_COUNTS = "im-key-counts-cache";
    public static final String MAP_TYPING = "im-typing";
    public static final String MAP_ROOM_TYPING_SEQ = "im-room-typing-seq";
    public static final String MAP_PRESENCE = "im-presence";
    public static final String MAP_COUNTERS = "im-counters";
    public static final String MAP_MAINTENANCE_LOCKS = "im-maintenance-locks";
    public static final String MAP_RATE_LIMIT = "im-rate-limit";
    public static final String MAP_LOGIN_FAILURES = "im-login-failures";
    public static final String TOPIC_SYNC_WAKEUP = "im-sync-wakeup";

    @Bean(destroyMethod = "shutdown")
    @ConditionalOnProperty(prefix = "matrix.cluster", name = "mode", havingValue = "hazelcast", matchIfMissing = true)
    public HazelcastInstance hazelcastInstance(MatrixProperties props) {
        MatrixProperties.Cluster cluster = props.cluster();
        MatrixProperties.Cache cache = props.cache();

        Config config = new Config();
        config.setClusterName(cluster.clusterName());
        config.setProperty("hazelcast.phone.home.enabled", "false");
        config.setProperty("hazelcast.logging.type", "slf4j");
        config.getJetConfig().setEnabled(false);

        NetworkConfig net = config.getNetworkConfig();
        net.setPort(cluster.port());
        net.setPortAutoIncrement(true);

        JoinConfig join = net.getJoin();
        join.getAutoDetectionConfig().setEnabled(false);
        if ("multicast".equalsIgnoreCase(cluster.discovery())) {
            join.getTcpIpConfig().setEnabled(false);
            join.getMulticastConfig().setEnabled(true);
        } else {
            join.getMulticastConfig().setEnabled(false);
            join.getTcpIpConfig().setEnabled(true).setMembers(cluster.members());
        }

        config.addMapConfig(new MapConfig(MAP_ROOM_STATE)
                .setTimeToLiveSeconds(cache.roomStateTtlSeconds())
                .setBackupCount(1)
                .setEvictionConfig(new EvictionConfig()
                        .setEvictionPolicy(EvictionPolicy.LRU)
                        .setMaxSizePolicy(MaxSizePolicy.PER_NODE)
                        .setSize(cache.roomStateMaxSize())));

        config.addMapConfig(new MapConfig(MAP_KEY_COUNTS)
                .setTimeToLiveSeconds(cache.keyCountTtlSeconds())
                .setBackupCount(1)
                .setEvictionConfig(new EvictionConfig()
                        .setEvictionPolicy(EvictionPolicy.LRU)
                        .setMaxSizePolicy(MaxSizePolicy.PER_NODE)
                        .setSize(50_000)));

        config.addMapConfig(new MapConfig(MAP_TYPING)
                .setTimeToLiveSeconds(120)
                .setBackupCount(1));
        config.addMapConfig(new MapConfig(MAP_ROOM_TYPING_SEQ)
                .setTimeToLiveSeconds(86_400)
                .setBackupCount(1));
        config.addMapConfig(new MapConfig(MAP_PRESENCE)
                .setTimeToLiveSeconds(86_400)
                .setBackupCount(1));

        // Bounded LRU maps for IP rate limits and account lockout counters
        config.addMapConfig(new MapConfig(MAP_RATE_LIMIT)
                .setTimeToLiveSeconds(300)
                .setBackupCount(1)
                .setEvictionConfig(new EvictionConfig()
                        .setEvictionPolicy(EvictionPolicy.LRU)
                        .setMaxSizePolicy(MaxSizePolicy.PER_NODE)
                        .setSize(100_000)));
        config.addMapConfig(new MapConfig(MAP_LOGIN_FAILURES)
                .setTimeToLiveSeconds(3_600)
                .setBackupCount(1)
                .setEvictionConfig(new EvictionConfig()
                        .setEvictionPolicy(EvictionPolicy.LRU)
                        .setMaxSizePolicy(MaxSizePolicy.PER_NODE)
                        .setSize(100_000)));

        config.addMapConfig(new MapConfig(MAP_COUNTERS).setBackupCount(1));
        config.addMapConfig(new MapConfig(MAP_MAINTENANCE_LOCKS).setBackupCount(1));

        HazelcastInstance hz = Hazelcast.newHazelcastInstance(config);
        log.info("Started embedded Hazelcast node [cluster={}, discovery={}, port={}, members={}]",
                cluster.clusterName(), cluster.discovery(),
                hz.getCluster().getLocalMember().getAddress(),
                hz.getCluster().getMembers().size());
        return hz;
    }
}
