package com.enterprise.matrix.config;

public record AuthContext(String userId, String deviceId, String accessToken) {
    public static final String REQUEST_ATTR = "MATRIX_AUTH_CONTEXT";
}
