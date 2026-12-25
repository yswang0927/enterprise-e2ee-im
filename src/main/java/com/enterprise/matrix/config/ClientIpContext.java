package com.enterprise.matrix.config;

/**
 * Request-scoped holder for the resolved client IP address used by rate limiting and audit logging.
 */
public final class ClientIpContext {

    private static final ThreadLocal<String> CURRENT_IP = new ThreadLocal<>();

    private ClientIpContext() {}

    public static void set(String ip) {
        CURRENT_IP.set(ip);
    }

    public static String get() {
        String ip = CURRENT_IP.get();
        return (ip == null || ip.isBlank()) ? "unknown" : ip;
    }

    public static void clear() {
        CURRENT_IP.remove();
    }
}
