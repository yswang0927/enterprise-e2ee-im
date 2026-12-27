package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixProperties;
import com.enterprise.matrix.service.MediaService;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;

@RestController
public class MediaController {

    private static final Set<String> SAFE_INLINE_TYPES = Set.of(
            "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
            "video/mp4", "video/webm",
            "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"
    );

    private static final Set<String> DANGEROUS_ACTIVE_TYPES = Set.of(
            "text/html", "application/xhtml+xml", "image/svg+xml",
            "text/javascript", "application/javascript", "application/x-javascript",
            "text/xml", "application/xml"
    );

    private final MediaService mediaService;
    private final MatrixProperties props;

    public MediaController(MediaService mediaService, MatrixProperties props) {
        this.mediaService = mediaService;
        this.props = props;
    }

    @GetMapping({"/_matrix/media/v3/config", "/_matrix/media/r0/config", "/_matrix/client/v1/media/config"})
    public Map<String, Object> config() {
        return Map.of("m.upload.size", props.maxMediaSizeBytes());
    }

    @PostMapping({"/_matrix/media/v3/upload", "/_matrix/media/r0/upload", "/_matrix/client/v1/media/upload"})
    public Map<String, Object> upload(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody byte[] data,
            @RequestHeader(value = "Content-Type", required = false) String contentType,
            @RequestParam(required = false) String filename,
            @RequestParam(name = "room_id", required = false) String roomId
    ) throws IOException {
        return mediaService.upload(ctx, data, contentType, filename, roomId);
    }

    @GetMapping({
            "/_matrix/media/v3/download/{serverName}/{mediaId}",
            "/_matrix/media/r0/download/{serverName}/{mediaId}",
            "/_matrix/client/v1/media/download/{serverName}/{mediaId}",
            "/_matrix/media/v3/download/{serverName}/{mediaId}/{fileName}",
            "/_matrix/client/v1/media/download/{serverName}/{mediaId}/{fileName}",
            "/_matrix/media/v3/thumbnail/{serverName}/{mediaId}",
            "/_matrix/media/r0/thumbnail/{serverName}/{mediaId}",
            "/_matrix/client/v1/media/thumbnail/{serverName}/{mediaId}"
    })
    public ResponseEntity<Resource> download(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String serverName,
            @PathVariable String mediaId
    ) throws IOException {
        MediaService.MediaResource res = mediaService.download(ctx, serverName, mediaId);

        String ct = res.contentType() != null ? res.contentType().toLowerCase() : MediaType.APPLICATION_OCTET_STREAM_VALUE;
        boolean isDangerous = DANGEROUS_ACTIVE_TYPES.contains(ct);
        boolean allowInline = !isDangerous && SAFE_INLINE_TYPES.contains(ct);

        String responseContentType = isDangerous ? MediaType.APPLICATION_OCTET_STREAM_VALUE : ct;
        ContentDisposition.Builder cdBuilder = allowInline
                ? ContentDisposition.inline()
                : ContentDisposition.attachment();
        if (res.fileName() != null && !res.fileName().isBlank()) {
            cdBuilder.filename(res.fileName(), StandardCharsets.UTF_8);
        }

        return ResponseEntity.ok()
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "sandbox; default-src 'none'; script-src 'none'; object-src 'none';")
                .header("Cross-Origin-Resource-Policy", "cross-origin")
                .header(HttpHeaders.CONTENT_DISPOSITION, cdBuilder.build().toString())
                .contentLength(res.contentLength())
                .contentType(MediaType.parseMediaType(responseContentType))
                .body(new FileSystemResource(res.file()));
    }
}
