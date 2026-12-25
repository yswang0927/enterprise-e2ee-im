package com.enterprise.matrix.service;

import com.enterprise.matrix.config.ClientIpContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.util.*;

/**
 * Persists structured security & administrative audit events in im_audit_logs using an independent
 * REQUIRES_NEW transaction so denied/failed security attempts are preserved even if the outer
 * business transaction rolls back. Never records plaintext passwords, access tokens, or message bodies.
 */
@Service
public class AuditService {

    private static final Logger auditLog = LoggerFactory.getLogger("AUDIT");
    private static final Logger log = LoggerFactory.getLogger(AuditService.class);

    private final JdbcTemplate jdbc;
    private final JsonMapper jsonMapper;
    private final MatrixMetrics metrics;
    private final TransactionTemplate txTemplate;

    public AuditService(
            JdbcTemplate jdbc,
            JsonMapper jsonMapper,
            MatrixMetrics metrics,
            PlatformTransactionManager transactionManager
    ) {
        this.jdbc = jdbc;
        this.jsonMapper = jsonMapper;
        this.metrics = metrics;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public void record(
            String actorUserId,
            String actorDeviceId,
            String action,
            String targetType,
            String targetId,
            String outcome,
            Map<String, Object> details
    ) {
        String id = "aud_" + UUID.randomUUID().toString().replace("-", "");
        long now = System.currentTimeMillis();
        String clientIp = ClientIpContext.get();
        String detailJson = null;
        if (details != null && !details.isEmpty()) {
            try {
                detailJson = jsonMapper.writeValueAsString(details);
            } catch (Exception ignored) {
            }
        }

        final String finalDetailJson = detailJson;
        auditLog.info("action={} outcome={} actor={} device={} ip={} targetType={} targetId={} details={}",
                action, outcome, actorUserId, actorDeviceId, clientIp, targetType, targetId, finalDetailJson);
        metrics.recordAuditLog(action, outcome);

        try {
            txTemplate.executeWithoutResult(status -> jdbc.update("""
                    INSERT INTO im_audit_logs
                        (id, created_at, actor_user_id, actor_device_id, client_ip, action, target_type, target_id, outcome, detail_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, id, now, actorUserId, actorDeviceId, clientIp, action, targetType, targetId, outcome, finalDetailJson));
        } catch (Exception ex) {
            log.warn("Failed to persist audit log entry [action={}, actor={}]: {}", action, actorUserId, ex.getMessage());
        }
    }

    public Map<String, Object> queryAuditLogs(
            String actorUserId,
            String action,
            String targetId,
            String outcome,
            Long sinceTs,
            Long untilTs,
            int limit,
            int offset
    ) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        int safeOffset = Math.max(offset, 0);

        StringBuilder where = new StringBuilder(" WHERE 1=1");
        List<Object> params = new ArrayList<>();
        if (actorUserId != null && !actorUserId.isBlank()) {
            where.append(" AND LOWER(COALESCE(actor_user_id, '')) LIKE ?");
            params.add("%" + actorUserId.trim().toLowerCase(Locale.ROOT) + "%");
        }
        if (action != null && !action.isBlank()) {
            where.append(" AND action = ?");
            params.add(action.trim());
        }
        if (targetId != null && !targetId.isBlank()) {
            where.append(" AND LOWER(COALESCE(target_id, '')) LIKE ?");
            params.add("%" + targetId.trim().toLowerCase(Locale.ROOT) + "%");
        }
        if (outcome != null && !outcome.isBlank()) {
            where.append(" AND outcome = ?");
            params.add(outcome.trim().toUpperCase(Locale.ROOT));
        }
        if (sinceTs != null && sinceTs > 0) {
            where.append(" AND created_at >= ?");
            params.add(sinceTs);
        }
        if (untilTs != null && untilTs > 0) {
            where.append(" AND created_at <= ?");
            params.add(untilTs);
        }

        Long total = jdbc.queryForObject(
                "SELECT COUNT(*) FROM im_audit_logs" + where,
                Long.class,
                params.toArray()
        );

        List<Object> pageParams = new ArrayList<>(params);
        pageParams.add(safeLimit);
        pageParams.add(safeOffset);

        List<Map<String, Object>> items = jdbc.query(
                "SELECT id, created_at, actor_user_id, actor_device_id, client_ip, action, target_type, target_id, outcome, detail_json " +
                "FROM im_audit_logs" + where + " ORDER BY created_at DESC LIMIT ? OFFSET ?",
                (rs, rn) -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", rs.getString("id"));
                    row.put("created_at", rs.getLong("created_at"));
                    row.put("actor_user_id", rs.getString("actor_user_id"));
                    row.put("actor_device_id", rs.getString("actor_device_id"));
                    row.put("client_ip", rs.getString("client_ip"));
                    row.put("action", rs.getString("action"));
                    row.put("target_type", rs.getString("target_type"));
                    row.put("target_id", rs.getString("target_id"));
                    row.put("outcome", rs.getString("outcome"));
                    String dj = rs.getString("detail_json");
                    row.put("details", (dj != null && !dj.isBlank()) ? jsonMapper.readTree(dj) : null);
                    return row;
                },
                pageParams.toArray()
        );

        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("total", total == null ? 0L : total);
        resp.put("limit", safeLimit);
        resp.put("offset", safeOffset);
        resp.put("items", items);
        return resp;
    }
}
