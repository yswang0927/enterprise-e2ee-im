package com.enterprise.matrix.service;

import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.UUID;

@Component
public class MatrixIdUtil {

    private static final SecureRandom RANDOM = new SecureRandom();
    private final MatrixProperties props;

    public MatrixIdUtil(MatrixProperties props) {
        this.props = props;
    }

    public String serverName() {
        return props.serverName();
    }

    public String normalizeUserId(String raw) {
        if (raw == null || raw.isBlank()) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("@") && trimmed.contains(":")) {
            return trimmed;
        }
        String localpart = trimmed.startsWith("@") ? trimmed.substring(1) : trimmed;
        return "@" + localpart + ":" + props.serverName();
    }

    public String newRoomId() {
        return "!" + UUID.randomUUID().toString().replace("-", "").substring(0, 18) + ":" + props.serverName();
    }

    public String newEventId() {
        byte[] bytes = new byte[18];
        RANDOM.nextBytes(bytes);
        return "$" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public String newDeviceId() {
        byte[] bytes = new byte[8];
        RANDOM.nextBytes(bytes);
        return "DEV_" + HexFormat.of().withUpperCase().formatHex(bytes);
    }

    public String newAccessToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return "syt_" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public String newMediaId() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
