package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestAttribute;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Matrix Client-Server v3 VoIP TURN server discovery endpoint.
 * Returns {} (200 OK) when TURN is not configured so clients do not log 404 errors,
 * or generates coturn-compatible HMAC-SHA1 ephemeral credentials when configured.
 */
@RestController
@RequestMapping({"/_matrix/client/v3", "/_matrix/client/r0"})
public class VoipController {

    private final MatrixProperties props;

    public VoipController(MatrixProperties props) {
        this.props = props;
    }

    @GetMapping("/voip/turnServer")
    public Map<String, Object> turnServer(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        MatrixProperties.Voip voip = props.voip();
        List<String> turnUris = voip.turnUris();
        if (turnUris.isEmpty()) {
            return Map.of();
        }
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("uris", turnUris);
        resp.put("ttl", voip.turnTtlSeconds());
        if (!voip.turnSharedSecret().isBlank()) {
            long expiresAtEpochSec = (System.currentTimeMillis() / 1000L) + voip.turnTtlSeconds();
            String username = expiresAtEpochSec + ":" + ctx.userId();
            resp.put("username", username);
            resp.put("password", hmacSha1Base64(voip.turnSharedSecret(), username));
        }
        return resp;
    }

    private static String hmacSha1Base64(String secret, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            byte[] raw = mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(raw);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Failed to compute TURN HMAC-SHA1 credential", e);
        }
    }
}
