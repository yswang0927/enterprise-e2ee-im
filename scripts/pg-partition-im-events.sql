-- ============================================================================
-- PostgreSQL 16 Native Range Partitioning Reference Script for im_events
-- ============================================================================
-- By default, the application keeps 100% database-agnostic SQL and uses
-- MaintenanceService.archiveOldEvents() to move aged timeline events
-- (state_key IS NULL) from im_events into im_events_archive.
--
-- For ultra-large PostgreSQL deployments (>100M events) where online partition
-- DETACH / DROP is preferred, DBA can migrate im_events to native RANGE
-- partitioning on stream_id during a maintenance window with ZERO Java changes:
-- ============================================================================

-- 1. Create partitioned table matching current im_events schema
CREATE TABLE im_events_part (
    stream_id            BIGINT       NOT NULL,
    event_id             VARCHAR(128) NOT NULL,
    room_id              VARCHAR(128) NOT NULL,
    sender               VARCHAR(128) NOT NULL,
    event_type           VARCHAR(128) NOT NULL,
    state_key            VARCHAR(256),
    content_json         TEXT         NOT NULL,
    origin_server_ts     BIGINT       NOT NULL,
    txn_id               VARCHAR(128),
    redacts              VARCHAR(128),
    redacted_by_event_id VARCHAR(128),
    redacted_by_json     TEXT,
    relates_to_event_id  VARCHAR(128),
    rel_type             VARCHAR(64),
    PRIMARY KEY (stream_id)
) PARTITION BY RANGE (stream_id);

-- 2. Create partitions (example: 10M stream_id per partition)
CREATE TABLE im_events_p0 PARTITION OF im_events_part FOR VALUES FROM (0) TO (10000000);
CREATE TABLE im_events_p1 PARTITION OF im_events_part FOR VALUES FROM (10000000) TO (20000000);
CREATE TABLE im_events_p2 PARTITION OF im_events_part FOR VALUES FROM (20000000) TO (30000000);
CREATE TABLE im_events_default PARTITION OF im_events_part DEFAULT;

-- 3. Recreate indexes (automatically propagated to child partitions in PG 16)
CREATE INDEX idx_im_events_p_event_id    ON im_events_part (event_id);
CREATE INDEX idx_im_events_p_room_stream ON im_events_part (room_id, stream_id);
CREATE INDEX idx_im_events_p_room_state  ON im_events_part (room_id, event_type, state_key);
CREATE INDEX idx_im_events_p_txn         ON im_events_part (room_id, sender, txn_id);
CREATE INDEX idx_im_events_p_relates     ON im_events_part (room_id, relates_to_event_id, stream_id);
CREATE INDEX idx_im_events_p_unread      ON im_events_part (room_id, stream_id, event_type);
CREATE INDEX idx_im_events_p_origin_ts   ON im_events_part (origin_server_ts, stream_id);

-- 4. Swap tables inside a maintenance window:
-- BEGIN;
-- INSERT INTO im_events_part SELECT * FROM im_events;
-- ALTER TABLE im_events RENAME TO im_events_legacy;
-- ALTER TABLE im_events_part RENAME TO im_events;
-- COMMIT;
