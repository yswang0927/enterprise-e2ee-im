package com.enterprise.matrix.config;

import org.springframework.http.HttpStatus;

public class MatrixException extends RuntimeException {
    private final HttpStatus status;
    private final String errcode;
    private final Long retryAfterMs;

    public MatrixException(HttpStatus status, String errcode, String message) {
        this(status, errcode, message, null);
    }

    public MatrixException(HttpStatus status, String errcode, String message, Long retryAfterMs) {
        super(message);
        this.status = status;
        this.errcode = errcode;
        this.retryAfterMs = retryAfterMs;
    }

    public HttpStatus getStatus() {
        return status;
    }

    public String getErrcode() {
        return errcode;
    }

    public Long getRetryAfterMs() {
        return retryAfterMs;
    }

    public static MatrixException unauthorized(String errcode, String message) {
        return new MatrixException(HttpStatus.UNAUTHORIZED, errcode, message);
    }

    public static MatrixException forbidden(String message) {
        return new MatrixException(HttpStatus.FORBIDDEN, "M_FORBIDDEN", message);
    }

    public static MatrixException forbidden(String errcode, String message) {
        return new MatrixException(HttpStatus.FORBIDDEN, errcode, message);
    }

    public static MatrixException notFound(String message) {
        return new MatrixException(HttpStatus.NOT_FOUND, "M_NOT_FOUND", message);
    }

    public static MatrixException badRequest(String errcode, String message) {
        return new MatrixException(HttpStatus.BAD_REQUEST, errcode, message);
    }

    public static MatrixException tooLarge(String message) {
        return new MatrixException(HttpStatus.CONTENT_TOO_LARGE, "M_TOO_LARGE", message);
    }

    public static MatrixException limitExceeded(long retryAfterMs, String message) {
        return new MatrixException(HttpStatus.TOO_MANY_REQUESTS, "M_LIMIT_EXCEEDED", message, Math.max(retryAfterMs, 1000L));
    }
}
