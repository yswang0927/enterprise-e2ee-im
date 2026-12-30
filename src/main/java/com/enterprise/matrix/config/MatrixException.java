package com.enterprise.matrix.config;

import org.springframework.http.HttpStatus;

/**
 * Matrix C-S 错误异常。message 采用 VS Code l10n 风格：英文源文本即 key，
 * 动态值用 {0}、{1} 占位符（args 填充）。响应出口 MatrixExceptionHandler
 * 会按请求 Locale 经 L10n 翻译后写入 error 字段，errcode 保持不变。
 */
public class MatrixException extends RuntimeException {
    private final HttpStatus status;
    private final String errcode;
    private final Long retryAfterMs;
    private final Object[] args;

    /** 兼容旧调用：无占位参数的纯文本消息 */
    public MatrixException(HttpStatus status, String errcode, String message) {
        this(status, errcode, message, null, null);
    }

    public MatrixException(HttpStatus status, String errcode, String message, Long retryAfterMs) {
        this(status, errcode, message, retryAfterMs, null);
    }

    /** 带占位参数：message 为英文模板，args 供 MessageFormat 填充 */
    public MatrixException(HttpStatus status, String errcode, String message, Object... args) {
        this(status, errcode, message, null, args);
    }

    public MatrixException(HttpStatus status, String errcode, String message, Long retryAfterMs, Object[] args) {
        super(message);
        this.status = status;
        this.errcode = errcode;
        this.retryAfterMs = retryAfterMs;
        this.args = args;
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

    public Object[] getArgs() {
        return args;
    }

    public static MatrixException unauthorized(String errcode, String message, Object... args) {
        return new MatrixException(HttpStatus.UNAUTHORIZED, errcode, message, args);
    }

    public static MatrixException forbidden(String message, Object... args) {
        return new MatrixException(HttpStatus.FORBIDDEN, "M_FORBIDDEN", message, args);
    }

    public static MatrixException forbidden(String errcode, String message, Object... args) {
        return new MatrixException(HttpStatus.FORBIDDEN, errcode, message, args);
    }

    public static MatrixException notFound(String message, Object... args) {
        return new MatrixException(HttpStatus.NOT_FOUND, "M_NOT_FOUND", message, args);
    }

    public static MatrixException badRequest(String errcode, String message, Object... args) {
        return new MatrixException(HttpStatus.BAD_REQUEST, errcode, message, args);
    }

    public static MatrixException tooLarge(String message, Object... args) {
        return new MatrixException(HttpStatus.CONTENT_TOO_LARGE, "M_TOO_LARGE", message, args);
    }

    public static MatrixException limitExceeded(long retryAfterMs, String message, Object... args) {
        return new MatrixException(HttpStatus.TOO_MANY_REQUESTS, "M_LIMIT_EXCEEDED", message, Math.max(retryAfterMs, 1000L), args);
    }
}
