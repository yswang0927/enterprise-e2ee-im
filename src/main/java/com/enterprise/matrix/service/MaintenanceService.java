package com.enterprise.matrix.service;

import com.enterprise.matrix.config.MatrixProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Map;

/**
 * Scheduled database hygiene and cold-archiving jobs preventing unbounded table growth:
 * - Purges expired im_to_device_txns idempotency keys
 * - Purges claimed im_one_time_keys past retention window
 * - Purges orphan (deleted device) and expired im_to_device_messages
 * - Purges aged im_device_list_changes history
 * - Cold-archives aged non-state timeline events from im_events into im_events_archive
 * - Purges expired im_events_archive & im_audit_logs when retention policies are configured
 * All SQL is 100% standard cross-database SQL and guarded by distributed cluster leases.
 */
@Service
public class MaintenanceService {

    private static final Logger log = LoggerFactory.getLogger(MaintenanceService.class);

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate namedJdbc;
    private final ClusterSupport cluster;
    private final MatrixProperties props;
    private final MatrixMetrics metrics;
    private final TransactionTemplate txTemplate;

    public MaintenanceService(
            JdbcTemplate jdbc,
            NamedParameterJdbcTemplate namedJdbc,
            ClusterSupport cluster,
            MatrixProperties props,
            MatrixMetrics metrics,
            PlatformTransactionManager transactionManager
    ) {
        this.jdbc = jdbc;
        this.namedJdbc = namedJdbc;
        this.cluster = cluster;
        this.props = props;
        this.metrics = metrics;
        this.txTemplate = new TransactionTemplate(transactionManager);
        this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * Purges expired im_to_device_txns and claimed im_one_time_keys every 30 minutes.
     */
    @Scheduled(fixedDelay = 1_800_000L, initialDelay = 60_000L)
    public void cleanupTxnsAndClaimedOtks() {
        if (!cluster.tryAcquireLease("cleanup-txns-otks", 300)) {
            return;
        }
        MatrixProperties.Maintenance cfg = props.maintenance();
        long now = System.currentTimeMillis();
        int batchSize = cfg.cleanupBatchSize();

        long txnCutoff = now - cfg.toDeviceTxnRetentionHours() * 3_600_000L;
        int removedTxns = deleteToDeviceTxnsInBatches(txnCutoff, batchSize);

        long otkCutoff = now - cfg.claimedOtkRetentionHours() * 3_600_000L;
        int removedOtks = deleteClaimedOtksInBatches(otkCutoff, batchSize);

        if (removedTxns > 0 || removedOtks > 0) {
            log.info("Maintenance purged {} im_to_device_txns and {} claimed im_one_time_keys",
                    removedTxns, removedOtks);
        }
    }

    /**
     * Purges orphan to_device messages (targeting removed devices) and aged messages every hour.
     */
    @Scheduled(fixedDelay = 3_600_000L, initialDelay = 120_000L)
    public void cleanupToDeviceMessages() {
        if (!cluster.tryAcquireLease("cleanup-todevice-msgs", 600)) {
            return;
        }
        MatrixProperties.Maintenance cfg = props.maintenance();
        long msgCutoff = System.currentTimeMillis() - cfg.toDeviceMsgRetentionDays() * 86_400_000L;
        int batchSize = cfg.cleanupBatchSize();

        int removedOrphans = deleteOrphanToDeviceMessagesInBatches(batchSize);
        int removedExpired = deleteExpiredToDeviceMessagesInBatches(msgCutoff, batchSize);

        if (removedOrphans > 0 || removedExpired > 0) {
            log.info("Maintenance purged {} orphan and {} expired im_to_device_messages",
                    removedOrphans, removedExpired);
        }
    }

    /**
     * Cold-archives non-state timeline events (state_key IS NULL) older than eventArchiveAfterDays
     * into im_events_archive in atomic batches. Room state events are NEVER archived so current
     * room state integrity is always preserved. Runs daily at 02:30.
     */
    @Scheduled(cron = "0 30 2 * * *")
    public void archiveOldEvents() {
        MatrixProperties.Maintenance cfg = props.maintenance();
        if (cfg.eventArchiveAfterDays() <= 0) {
            return;
        }
        if (!cluster.tryAcquireLease("archive-old-events", 1800)) {
            return;
        }
        long now = System.currentTimeMillis();
        long cutoff = now - cfg.eventArchiveAfterDays() * 86_400_000L;
        int batchSize = cfg.cleanupBatchSize();

        int totalArchived = 0;
        for (int round = 0; round < 100; round++) {
            List<Long> streamIds = jdbc.query("""
                    SELECT stream_id
                    FROM im_events
                    WHERE state_key IS NULL AND origin_server_ts < ?
                    ORDER BY stream_id ASC
                    LIMIT ?
                    """, (rs, rn) -> rs.getLong("stream_id"), cutoff, batchSize);
            if (streamIds.isEmpty()) {
                break;
            }
            Integer moved = txTemplate.execute(status -> {
                namedJdbc.update("""
                        INSERT INTO im_events_archive
                            (stream_id, event_id, room_id, sender, event_type, state_key, content_json,
                             origin_server_ts, txn_id, redacts, redacted_by_event_id, redacted_by_json,
                             relates_to_event_id, rel_type, archived_at)
                        SELECT stream_id, event_id, room_id, sender, event_type, state_key, content_json,
                               origin_server_ts, txn_id, redacts, redacted_by_event_id, redacted_by_json,
                               relates_to_event_id, rel_type, :archivedAt
                        FROM im_events
                        WHERE stream_id IN (:ids)
                        """, Map.of("ids", streamIds, "archivedAt", now));
                return namedJdbc.update(
                        "DELETE FROM im_events WHERE stream_id IN (:ids)",
                        Map.of("ids", streamIds)
                );
            });
            int movedCount = moved == null ? 0 : moved;
            totalArchived += movedCount;
            if (streamIds.size() < batchSize || movedCount == 0) {
                break;
            }
        }

        if (totalArchived > 0) {
            metrics.recordEventsArchived(totalArchived);
            log.info("Archived {} aged timeline event(s) from im_events to im_events_archive (cutoff={}d)",
                    totalArchived, cfg.eventArchiveAfterDays());
        }

        // Optional purge of very old cold archive rows
        if (cfg.eventArchiveRetentionDays() > 0) {
            long archCutoff = now - cfg.eventArchiveRetentionDays() * 86_400_000L;
            int purgedArchive = 0;
            for (int round = 0; round < 50; round++) {
                List<Long> ids = jdbc.query(
                        "SELECT stream_id FROM im_events_archive WHERE archived_at < ? ORDER BY stream_id ASC LIMIT ?",
                        (rs, rn) -> rs.getLong("stream_id"),
                        archCutoff, batchSize
                );
                if (ids.isEmpty()) break;
                purgedArchive += namedJdbc.update(
                        "DELETE FROM im_events_archive WHERE stream_id IN (:ids)",
                        Map.of("ids", ids)
                );
                if (ids.size() < batchSize) break;
            }
            if (purgedArchive > 0) {
                log.info("Purged {} expired row(s) from im_events_archive (retention={}d)",
                        purgedArchive, cfg.eventArchiveRetentionDays());
            }
        }
    }

    /**
     * Purges aged im_device_list_changes & expired im_audit_logs daily at 03:00.
     */
    @Scheduled(cron = "0 0 3 * * *")
    public void cleanupDeviceListChangesAndAuditLogs() {
        if (!cluster.tryAcquireLease("cleanup-device-list-changes", 600)) {
            return;
        }
        MatrixProperties.Maintenance cfg = props.maintenance();
        long now = System.currentTimeMillis();
        int batchSize = cfg.cleanupBatchSize();

        long dlcCutoff = now - cfg.deviceListChangeRetentionDays() * 86_400_000L;
        int totalDlc = 0;
        for (int round = 0; round < 50; round++) {
            List<Long> ids = jdbc.query(
                    "SELECT stream_id FROM im_device_list_changes WHERE created_at IS NOT NULL AND created_at < ? ORDER BY stream_id ASC LIMIT ?",
                    (rs, rn) -> rs.getLong("stream_id"),
                    dlcCutoff, batchSize
            );
            if (ids.isEmpty()) break;
            totalDlc += namedJdbc.update(
                    "DELETE FROM im_device_list_changes WHERE stream_id IN (:ids)",
                    Map.of("ids", ids)
            );
            if (ids.size() < batchSize) break;
        }
        if (totalDlc > 0) {
            log.info("Maintenance purged {} aged im_device_list_changes rows", totalDlc);
        }

        if (cfg.auditLogRetentionDays() > 0) {
            long auditCutoff = now - cfg.auditLogRetentionDays() * 86_400_000L;
            int totalAudit = 0;
            for (int round = 0; round < 50; round++) {
                List<String> ids = jdbc.query(
                        "SELECT id FROM im_audit_logs WHERE created_at < ? ORDER BY created_at ASC LIMIT ?",
                        (rs, rn) -> rs.getString("id"),
                        auditCutoff, batchSize
                );
                if (ids.isEmpty()) break;
                totalAudit += namedJdbc.update(
                        "DELETE FROM im_audit_logs WHERE id IN (:ids)",
                        Map.of("ids", ids)
                );
                if (ids.size() < batchSize) break;
            }
            if (totalAudit > 0) {
                log.info("Maintenance purged {} expired im_audit_logs rows (retention={}d)",
                        totalAudit, cfg.auditLogRetentionDays());
            }
        }
    }

    private int deleteClaimedOtksInBatches(long cutoffMs, int batchSize) {
        int total = 0;
        for (int round = 0; round < 50; round++) {
            List<Long> ids = jdbc.query(
                    "SELECT id FROM im_one_time_keys WHERE claimed = TRUE AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY id ASC LIMIT ?",
                    (rs, rn) -> rs.getLong("id"),
                    cutoffMs, batchSize
            );
            if (ids.isEmpty()) break;
            total += namedJdbc.update(
                    "DELETE FROM im_one_time_keys WHERE id IN (:ids)",
                    Map.of("ids", ids)
            );
            if (ids.size() < batchSize) break;
        }
        return total;
    }

    private int deleteToDeviceTxnsInBatches(long cutoffMs, int batchSize) {
        int total = 0;
        for (int round = 0; round < 50; round++) {
            List<Long> tsList = jdbc.query(
                    "SELECT created_at FROM im_to_device_txns WHERE created_at < ? ORDER BY created_at ASC LIMIT ?",
                    (rs, rn) -> rs.getLong("created_at"),
                    cutoffMs, batchSize
            );
            if (tsList.isEmpty()) break;
            long upperBound = tsList.getLast();
            int deleted = jdbc.update(
                    "DELETE FROM im_to_device_txns WHERE created_at <= ?",
                    upperBound
            );
            total += deleted;
            if (tsList.size() < batchSize || deleted == 0) break;
        }
        return total;
    }

    private int deleteOrphanToDeviceMessagesInBatches(int batchSize) {
        int total = 0;
        for (int round = 0; round < 50; round++) {
            List<Long> ids = jdbc.query("""
                    SELECT m.stream_id
                    FROM im_to_device_messages m
                    WHERE NOT EXISTS (
                        SELECT 1 FROM im_devices d
                        WHERE d.user_id = m.target_user_id AND d.device_id = m.target_device_id
                    )
                    ORDER BY m.stream_id ASC
                    LIMIT ?
                    """,
                    (rs, rn) -> rs.getLong("stream_id"),
                    batchSize
            );
            if (ids.isEmpty()) break;
            total += namedJdbc.update(
                    "DELETE FROM im_to_device_messages WHERE stream_id IN (:ids)",
                    Map.of("ids", ids)
            );
            if (ids.size() < batchSize) break;
        }
        return total;
    }

    private int deleteExpiredToDeviceMessagesInBatches(long cutoffMs, int batchSize) {
        int total = 0;
        for (int round = 0; round < 50; round++) {
            List<Long> ids = jdbc.query(
                    "SELECT stream_id FROM im_to_device_messages WHERE created_at IS NOT NULL AND created_at < ? ORDER BY stream_id ASC LIMIT ?",
                    (rs, rn) -> rs.getLong("stream_id"),
                    cutoffMs, batchSize
            );
            if (ids.isEmpty()) break;
            total += namedJdbc.update(
                    "DELETE FROM im_to_device_messages WHERE stream_id IN (:ids)",
                    Map.of("ids", ids)
            );
            if (ids.size() < batchSize) break;
        }
        return total;
    }
}
