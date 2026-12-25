package com.enterprise.matrix.config;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import static org.junit.jupiter.api.Assertions.*;

class MatrixExceptionTest {

    @Test
    void limitExceededUsesHttp429AndRetryAfterMs() {
        MatrixException ex = MatrixException.limitExceeded(15_000L, "Slow down");
        assertEquals(HttpStatus.TOO_MANY_REQUESTS, ex.getStatus());
        assertEquals("M_LIMIT_EXCEEDED", ex.getErrcode());
        assertEquals(15_000L, ex.getRetryAfterMs());
    }

    @Test
    void tooLargeUsesHttp413ContentTooLarge() {
        MatrixException ex = MatrixException.tooLarge("File too big");
        assertEquals(HttpStatus.CONTENT_TOO_LARGE, ex.getStatus());
        assertEquals("M_TOO_LARGE", ex.getErrcode());
    }
}
