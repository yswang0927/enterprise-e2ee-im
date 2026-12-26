package com.enterprise.matrix.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

@ConfigurationProperties(prefix = "matrix")
public record MatrixProperties(
        String serverName,
        String publicBaseUrl,
        String mediaDir,
        long syncMaxTimeoutMs,
        long accessTokenTtlMs,
        long maxMediaSizeBytes,
        long userMediaQuotaBytes,
        int mediaRetentionDays,
        boolean dmAutoJoin,
        boolean groupAutoJoin,
        Security security,
        Cluster cluster,
        Cache cache,
        Maintenance maintenance,
        Voip voip
) {
    public MatrixProperties {
        if (serverName == null || serverName.isBlank()) serverName = "im.local";
        if (publicBaseUrl == null || publicBaseUrl.isBlank()) publicBaseUrl = "http://localhost:8008";
        if (mediaDir == null || mediaDir.isBlank()) mediaDir = "./data/media";
        if (syncMaxTimeoutMs <= 0) syncMaxTimeoutMs = 30_000L;
        if (accessTokenTtlMs <= 0) accessTokenTtlMs = 7L * 24 * 60 * 60 * 1000;
        if (maxMediaSizeBytes <= 0) maxMediaSizeBytes = 50L * 1024 * 1024;
        if (userMediaQuotaBytes <= 0) userMediaQuotaBytes = 500L * 1024 * 1024;
        if (mediaRetentionDays < 0) mediaRetentionDays = 0;
        if (security == null) security = new Security(false, "", 8, 20, 60, 5, 900, false);
        if (cluster == null) cluster = new Cluster("local", "matrix-enterprise-im", 5701, "tcp-ip", List.of("127.0.0.1"));
        if (cache == null) cache = new Cache(600, 10_000, 300);
        if (maintenance == null) maintenance = new Maintenance(24, 24, 30, 30, 180, 0, 365, 2000);
        if (voip == null) voip = new Voip(List.of(), "", 86400L);
    }

    public record Security(
            boolean registrationEnabled,
            String registrationToken,
            int passwordMinLength,
            int loginRateLimitMax,
            int loginRateLimitWindowSeconds,
            int loginMaxFailedAttempts,
            int loginLockoutSeconds,
            boolean trustProxyHeaders
    ) {
        public Security {
            if (registrationToken == null) registrationToken = "";
            if (passwordMinLength <= 0) passwordMinLength = 8;
            if (loginRateLimitMax <= 0) loginRateLimitMax = 20;
            if (loginRateLimitWindowSeconds <= 0) loginRateLimitWindowSeconds = 60;
            if (loginMaxFailedAttempts <= 0) loginMaxFailedAttempts = 5;
            if (loginLockoutSeconds <= 0) loginLockoutSeconds = 900;
        }
    }

    public record Cluster(
            String mode,
            String clusterName,
            int port,
            String discovery,
            List<String> members
    ) {
        public Cluster {
            if (mode == null || mode.isBlank()) mode = "local";
            if (clusterName == null || clusterName.isBlank()) clusterName = "matrix-enterprise-im";
            if (port <= 0) port = 5701;
            if (discovery == null || discovery.isBlank()) discovery = "tcp-ip";
            if (members == null || members.isEmpty()) members = List.of("127.0.0.1");
        }
    }

    public record Cache(
            int roomStateTtlSeconds,
            int roomStateMaxSize,
            int keyCountTtlSeconds
    ) {
        public Cache {
            if (roomStateTtlSeconds <= 0) roomStateTtlSeconds = 600;
            if (roomStateMaxSize <= 0) roomStateMaxSize = 10_000;
            if (keyCountTtlSeconds <= 0) keyCountTtlSeconds = 300;
        }
    }

    public record Maintenance(
            int toDeviceTxnRetentionHours,
            int claimedOtkRetentionHours,
            int deviceListChangeRetentionDays,
            int toDeviceMsgRetentionDays,
            int eventArchiveAfterDays,
            int eventArchiveRetentionDays,
            int auditLogRetentionDays,
            int cleanupBatchSize
    ) {
        public Maintenance {
            if (toDeviceTxnRetentionHours <= 0) toDeviceTxnRetentionHours = 24;
            if (claimedOtkRetentionHours <= 0) claimedOtkRetentionHours = 24;
            if (deviceListChangeRetentionDays <= 0) deviceListChangeRetentionDays = 30;
            if (toDeviceMsgRetentionDays <= 0) toDeviceMsgRetentionDays = 30;
            if (eventArchiveAfterDays < 0) eventArchiveAfterDays = 0;
            if (eventArchiveRetentionDays < 0) eventArchiveRetentionDays = 0;
            if (auditLogRetentionDays < 0) auditLogRetentionDays = 0;
            if (cleanupBatchSize <= 0) cleanupBatchSize = 2000;
        }
    }

    public record Voip(
            List<String> turnUris,
            String turnSharedSecret,
            long turnTtlSeconds
    ) {
        public Voip {
            turnUris = (turnUris == null)
                    ? List.of()
                    : turnUris.stream().filter(u -> u != null && !u.isBlank()).map(String::trim).toList();
            if (turnSharedSecret == null) turnSharedSecret = "";
            if (turnTtlSeconds <= 0) turnTtlSeconds = 86400L;
        }
    }
}
