package com.enterprise.matrix.config;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Standard Matrix User-Interactive Authentication API (UIAA) HTTP 401 response payload.
 */
public class MatrixUiaaException extends RuntimeException {

    private final Map<String, Object> body;

    public MatrixUiaaException(Map<String, Object> body) {
        super("UIAA authentication required");
        this.body = body;
    }

    public Map<String, Object> getBody() {
        return body;
    }

    public static MatrixUiaaException passwordChallenge(String sessionId, String errorMessage) {
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("flows", List.of(Map.of("stages", List.of("m.login.password"))));
        resp.put("params", Map.of());
        resp.put("session", sessionId);
        if (errorMessage != null && !errorMessage.isBlank()) {
            resp.put("errcode", "M_FORBIDDEN");
            resp.put("error", errorMessage);
        }
        return new MatrixUiaaException(resp);
    }
}
