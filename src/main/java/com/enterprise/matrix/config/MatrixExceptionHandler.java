package com.enterprise.matrix.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.LinkedHashMap;
import java.util.Map;

@RestControllerAdvice
public class MatrixExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(MatrixExceptionHandler.class);

    @ExceptionHandler(MatrixException.class)
    public ResponseEntity<Map<String, Object>> handleMatrix(MatrixException ex) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("errcode", ex.getErrcode());
        body.put("error", ex.getMessage() != null ? ex.getMessage() : ex.getErrcode());
        if (ex.getRetryAfterMs() != null) {
            body.put("retry_after_ms", ex.getRetryAfterMs());
        }
        return ResponseEntity.status(ex.getStatus()).body(body);
    }

    @ExceptionHandler(MatrixUiaaException.class)
    public ResponseEntity<Map<String, Object>> handleUiaa(MatrixUiaaException ex) {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(ex.getBody());
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<Map<String, Object>> handleTooLarge(MaxUploadSizeExceededException ex) {
        return ResponseEntity.status(HttpStatus.CONTENT_TOO_LARGE).body(Map.of(
                "errcode", "M_TOO_LARGE",
                "error", "Uploaded media exceeds the maximum allowed size"
        ));
    }

    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<Map<String, Object>> handleNotFound(NoResourceFoundException ex) {
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of(
                "errcode", "M_NOT_FOUND",
                "error", ex.getMessage() != null ? ex.getMessage() : "Not found"
        ));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, Object>> handleOther(Exception ex) {
        log.error("Unhandled Matrix server error", ex);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of(
                "errcode", "M_UNKNOWN",
                "error", "Internal server error"
        ));
    }
}
