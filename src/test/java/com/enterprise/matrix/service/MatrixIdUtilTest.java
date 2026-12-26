package com.enterprise.matrix.service;

import com.enterprise.matrix.config.MatrixProperties;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class MatrixIdUtilTest {

    private final MatrixIdUtil idUtil = new MatrixIdUtil(new MatrixProperties(
            "im.local", "http://localhost:8008", "./data/media",
            30_000L, 604_800_000L, 52_428_800L, 524_288_000L, 0, true, true,
            null, null, null, null, null
    ));

    @Test
    void normalizeUserIdHandlesLocalpartAndFullMxid() {
        assertEquals("@alice:im.local", idUtil.normalizeUserId("alice"));
        assertEquals("@alice:im.local", idUtil.normalizeUserId("@alice"));
        assertEquals("@alice:im.local", idUtil.normalizeUserId("@alice:im.local"));
        assertEquals("", idUtil.normalizeUserId("   "));
    }

    @Test
    void generatedIdsMatchMatrixPrefixes() {
        assertTrue(idUtil.newRoomId().startsWith("!"));
        assertTrue(idUtil.newRoomId().endsWith(":im.local"));
        assertTrue(idUtil.newEventId().startsWith("$"));
        assertTrue(idUtil.newDeviceId().startsWith("DEV_"));
        assertTrue(idUtil.newAccessToken().startsWith("syt_"));
        assertTrue(idUtil.newMediaId().length() >= 16);
    }

    @Test
    void sha256HexMatchesKnownVector() {
        assertEquals(
                "8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92",
                idUtil.sha256Hex("123456")
        );
    }
}
