package com.enterprise.matrix.service;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Arrays;
import java.util.Base64;

import static org.junit.jupiter.api.Assertions.*;

class MatrixCryptoUtilTest {

    private final JsonMapper jsonMapper = new JsonMapper();
    private final MatrixCryptoUtil cryptoUtil = new MatrixCryptoUtil(jsonMapper);

    @Test
    void canonicalJsonSortsKeysAndStripsSignaturesAndUnsigned() {
        String raw = """
                {
                  "z": 1,
                  "a": {"d": true, "b": "hello"},
                  "signatures": {"@alice:im.local": {"ed25519:DEV1": "sig"}},
                  "unsigned": {"device_display_name": "Web"}
                }
                """;
        JsonNode node = jsonMapper.readTree(raw);
        String canonical = new String(cryptoUtil.canonicalJsonBytes(node, true), StandardCharsets.UTF_8);
        assertEquals("{\"a\":{\"b\":\"hello\",\"d\":true},\"z\":1}", canonical);
    }

    @Test
    void ed25519SignAndVerifySucceedsAndRejectsTamperedPayload() throws Exception {
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("Ed25519");
        KeyPair kp = kpg.generateKeyPair();
        byte[] spki = kp.getPublic().getEncoded();
        // Raw 32-byte Ed25519 public key is the tail of RFC 8410 SPKI DER
        byte[] rawPub = Arrays.copyOfRange(spki, spki.length - 32, spki.length);
        String pubB64 = Base64.getEncoder().withoutPadding().encodeToString(rawPub);

        assertTrue(cryptoUtil.isValidEd25519PublicKey(pubB64));
        assertFalse(cryptoUtil.isValidEd25519PublicKey("not-a-valid-key"));

        ObjectNode payload = jsonMapper.createObjectNode();
        payload.put("user_id", "@alice:im.local");
        payload.put("device_id", "DEV_01");
        payload.putObject("keys").put("ed25519:DEV_01", pubB64);

        byte[] canonicalBytes = cryptoUtil.canonicalJsonBytes(payload, true);
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(kp.getPrivate());
        signer.update(canonicalBytes);
        String sigB64 = Base64.getEncoder().withoutPadding().encodeToString(signer.sign());

        payload.putObject("signatures")
                .putObject("@alice:im.local")
                .put("ed25519:DEV_01", sigB64);

        assertTrue(cryptoUtil.verifyJsonSignature(payload, "@alice:im.local", "ed25519:DEV_01", pubB64));

        // Tamper with payload and verify rejection
        payload.put("device_id", "DEV_EVIL");
        assertFalse(cryptoUtil.verifyJsonSignature(payload, "@alice:im.local", "ed25519:DEV_01", pubB64));
    }
}
