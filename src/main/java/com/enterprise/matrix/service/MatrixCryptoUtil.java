package com.enterprise.matrix.service;

import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;

/**
 * Matrix Canonical JSON serialization and native JDK Ed25519 signature verification
 * (RFC 8410 SPKI encoding, zero third-party crypto dependencies).
 */
@Component
public class MatrixCryptoUtil {

    // RFC 8410 SubjectPublicKeyInfo prefix for Ed25519 (OID 1.3.101.112 + 32-byte BIT STRING)
    private static final byte[] ED25519_SPKI_PREFIX = new byte[]{
            0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00
    };

    private static final Comparator<String> CODE_POINT_COMPARATOR = (a, b) -> {
        int i = 0, j = 0;
        while (i < a.length() && j < b.length()) {
            int cpA = a.codePointAt(i);
            int cpB = b.codePointAt(j);
            if (cpA != cpB) {
                return Integer.compare(cpA, cpB);
            }
            i += Character.charCount(cpA);
            j += Character.charCount(cpB);
        }
        return Integer.compare(a.length() - i, b.length() - j);
    };

    private final JsonMapper jsonMapper;

    public MatrixCryptoUtil(JsonMapper jsonMapper) {
        this.jsonMapper = jsonMapper;
    }

    /**
     * Produces Matrix Canonical JSON bytes (UTF-8, keys sorted by Unicode code point,
     * no insignificant whitespace, optionally stripping top-level "signatures" and "unsigned").
     */
    public byte[] canonicalJsonBytes(JsonNode node, boolean stripSignaturesAndUnsigned) {
        JsonNode canonical = canonicalizeNode(node, stripSignaturesAndUnsigned);
        return jsonMapper.writeValueAsString(canonical).getBytes(StandardCharsets.UTF_8);
    }

    private JsonNode canonicalizeNode(JsonNode node, boolean stripTopLevelMeta) {
        if (node == null || node.isNull() || node.isValueNode()) {
            return node;
        }
        if (node.isArray()) {
            ArrayNode arr = jsonMapper.createArrayNode();
            for (JsonNode child : node) {
                arr.add(canonicalizeNode(child, false));
            }
            return arr;
        }
        if (node.isObject()) {
            List<String> keys = new ArrayList<>();
            node.properties().forEach(entry -> {
                String k = entry.getKey();
                if (stripTopLevelMeta && ("signatures".equals(k) || "unsigned".equals(k))) {
                    return;
                }
                keys.add(k);
            });
            keys.sort(CODE_POINT_COMPARATOR);

            ObjectNode sorted = jsonMapper.createObjectNode();
            for (String k : keys) {
                sorted.set(k, canonicalizeNode(node.get(k), false));
            }
            return sorted;
        }
        return node;
    }

    public byte[] decodeUnpaddedBase64(String b64) {
        if (b64 == null || b64.isBlank()) {
            throw new IllegalArgumentException("Empty base64 input");
        }
        String clean = b64.trim();
        int mod = clean.length() % 4;
        if (mod == 2) {
            clean = clean + "==";
        } else if (mod == 3) {
            clean = clean + "=";
        } else if (mod == 1) {
            throw new IllegalArgumentException("Invalid base64 length");
        }
        return Base64.getDecoder().decode(clean);
    }

    public boolean isValidEd25519PublicKey(String pubKeyB64) {
        try {
            byte[] raw = decodeUnpaddedBase64(pubKeyB64);
            if (raw.length != 32) return false;
            buildEd25519PublicKey(raw);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public boolean verifyEd25519(String pubKeyB64, byte[] payload, String signatureB64) {
        try {
            byte[] rawPub = decodeUnpaddedBase64(pubKeyB64);
            byte[] sigBytes = decodeUnpaddedBase64(signatureB64);
            if (rawPub.length != 32 || sigBytes.length != 64) {
                return false;
            }
            PublicKey publicKey = buildEd25519PublicKey(rawPub);
            Signature verifier = Signature.getInstance("Ed25519");
            verifier.initVerify(publicKey);
            verifier.update(payload);
            return verifier.verify(sigBytes);
        } catch (Exception e) {
            return false;
        }
    }

    public boolean verifyJsonSignature(JsonNode signedObj, String signerUserId, String keyId, String pubKeyB64) {
        if (signedObj == null || !signedObj.isObject()) return false;
        JsonNode sigNode = signedObj.path("signatures").path(signerUserId).path(keyId);
        if (!sigNode.isString()) return false;
        String sigB64 = sigNode.asString("");
        if (sigB64.isBlank()) return false;
        byte[] canonical = canonicalJsonBytes(signedObj, true);
        return verifyEd25519(pubKeyB64, canonical, sigB64);
    }

    private PublicKey buildEd25519PublicKey(byte[] raw32) throws Exception {
        byte[] spki = new byte[ED25519_SPKI_PREFIX.length + 32];
        System.arraycopy(ED25519_SPKI_PREFIX, 0, spki, 0, ED25519_SPKI_PREFIX.length);
        System.arraycopy(raw32, 0, spki, ED25519_SPKI_PREFIX.length, 32);
        KeyFactory kf = KeyFactory.getInstance("Ed25519");
        return kf.generatePublic(new X509EncodedKeySpec(spki));
    }
}
