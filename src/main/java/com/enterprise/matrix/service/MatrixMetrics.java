package com.enterprise.matrix.service;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.function.Supplier;

/**
 * Central Micrometer business metrics registry for Prometheus scraping (/actuator/prometheus).
 * Tolerates absent MeterRegistry in lightweight unit tests.
 */
@Component
public class MatrixMetrics {

    private final MeterRegistry registry;

    public MatrixMetrics(ObjectProvider<MeterRegistry> registryProvider) {
        this.registry = registryProvider.getIfAvailable();
    }

    public void recordLogin(String result) {
        increment("matrix.auth.login.total", "result", result);
    }

    public void recordRegistration(String source) {
        increment("matrix.auth.register.total", "source", source);
    }

    public void recordRoomEventSent(String eventType) {
        increment("matrix.events.sent.total", "type", eventType == null ? "unknown" : eventType);
    }

    public void recordEventsArchived(long count) {
        if (registry == null || count <= 0) return;
        Counter.builder("matrix.events.archived.total")
                .description("Total number of historical room events moved to cold archive")
                .register(registry)
                .increment(count);
    }

    public void recordAuditLog(String action, String outcome) {
        if (registry == null) return;
        Counter.builder("matrix.audit.events.total")
                .tag("action", action == null ? "unknown" : action)
                .tag("outcome", outcome == null ? "unknown" : outcome)
                .register(registry)
                .increment();
    }

    public void registerActiveSyncGauge(Supplier<Number> activeWaitersSupplier) {
        if (registry == null) return;
        Gauge.builder("matrix.sync.active.longpolls", activeWaitersSupplier)
                .description("Current number of active /sync long-polling waiters on this node")
                .register(registry);
    }

    private void increment(String name, String tagKey, String tagVal) {
        if (registry == null) return;
        Counter.builder(name)
                .tag(tagKey, tagVal == null ? "unknown" : tagVal)
                .register(registry)
                .increment();
    }
}
