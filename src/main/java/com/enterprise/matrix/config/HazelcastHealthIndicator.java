package com.enterprise.matrix.config;

import com.enterprise.matrix.service.ClusterSupport;
import com.hazelcast.core.HazelcastInstance;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.stereotype.Component;

/**
 * Spring Boot 4 readiness health indicator for the embedded Hazelcast cluster.
 */
@Component("hazelcastCluster")
public class HazelcastHealthIndicator implements HealthIndicator {

    private final ObjectProvider<HazelcastInstance> hazelcastProvider;
    private final ClusterSupport cluster;
    private final MatrixProperties props;

    public HazelcastHealthIndicator(
            ObjectProvider<HazelcastInstance> hazelcastProvider,
            ClusterSupport cluster,
            MatrixProperties props
    ) {
        this.hazelcastProvider = hazelcastProvider;
        this.cluster = cluster;
        this.props = props;
    }

    @Override
    public Health health() {
        HazelcastInstance hz = hazelcastProvider.getIfAvailable();
        if (hz == null) {
            return Health.up()
                    .withDetail("mode", "local")
                    .withDetail("nodeId", cluster.localNodeId())
                    .build();
        }
        try {
            boolean running = hz.getLifecycleService().isRunning();
            int members = hz.getCluster().getMembers().size();
            Health.Builder builder = running ? Health.up() : Health.down();
            return builder
                    .withDetail("mode", "hazelcast")
                    .withDetail("clusterName", props.cluster().clusterName())
                    .withDetail("nodeId", cluster.localNodeId())
                    .withDetail("memberCount", members)
                    .withDetail("leader", cluster.isClusterLeader())
                    .build();
        } catch (Exception ex) {
            return Health.down(ex).withDetail("mode", "hazelcast").build();
        }
    }
}
