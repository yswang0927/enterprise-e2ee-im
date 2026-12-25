package com.enterprise.matrix.service;

import com.enterprise.matrix.config.HazelcastConfig;
import com.enterprise.matrix.config.MatrixException;
import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.stereotype.Component;

/**
 * Cluster-wide IP rate limiter and per-account brute-force lockout guard.
 * Checked strictly BEFORE BCrypt verification to protect CPU against credential stuffing floods.
 */
@Component
public class LoginRateLimiter {

    private final ClusterSupport cluster;
    private final MatrixProperties props;
    private final MatrixMetrics metrics;

    public LoginRateLimiter(ClusterSupport cluster, MatrixProperties props, MatrixMetrics metrics) {
        this.cluster = cluster;
        this.props = props;
        this.metrics = metrics;
    }

    public void checkIpRateLimit(String scope, String clientIp) {
        MatrixProperties.Security sec = props.security();
        long windowMs = sec.loginRateLimitWindowSeconds() * 1000L;
        long retryAfterMs = cluster.tryConsumeRateLimit(
                HazelcastConfig.MAP_RATE_LIMIT,
                scope + ":" + clientIp,
                sec.loginRateLimitMax(),
                windowMs,
                System.currentTimeMillis()
        );
        if (retryAfterMs > 0) {
            metrics.recordLogin("rate_limited");
            throw MatrixException.limitExceeded(retryAfterMs, "Too many requests from this IP; please retry later");
        }
    }

    public long getAccountLockoutRemainingMs(String userId) {
        return cluster.getLockoutRemainingMs(
                HazelcastConfig.MAP_LOGIN_FAILURES,
                userId,
                System.currentTimeMillis()
        );
    }

    public void checkAccountNotLocked(String userId) {
        long remainingMs = getAccountLockoutRemainingMs(userId);
        if (remainingMs > 0) {
            metrics.recordLogin("locked");
            throw MatrixException.limitExceeded(remainingMs, "Account temporarily locked due to repeated failed login attempts");
        }
    }

    public long recordLoginFailure(String userId) {
        MatrixProperties.Security sec = props.security();
        return cluster.recordFailedAttempt(
                HazelcastConfig.MAP_LOGIN_FAILURES,
                userId,
                sec.loginMaxFailedAttempts(),
                sec.loginLockoutSeconds() * 1000L,
                System.currentTimeMillis()
        );
    }

    public void clearLoginFailures(String userId) {
        cluster.removeKey(HazelcastConfig.MAP_LOGIN_FAILURES, userId);
    }
}
