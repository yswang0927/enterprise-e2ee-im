package com.enterprise.matrix.service;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.config.MatrixException;
import com.enterprise.matrix.config.MatrixProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

@Service
public class MediaService {

    private static final Logger log = LoggerFactory.getLogger(MediaService.class);
    private static final Pattern MEDIA_ID_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");

    private final JdbcTemplate jdbc;
    private final MatrixIdUtil idUtil;
    private final MatrixProperties props;
    private final ClusterSupport cluster;
    private final Path mediaRoot;

    public MediaService(
            JdbcTemplate jdbc,
            MatrixIdUtil idUtil,
            MatrixProperties props,
            ClusterSupport cluster
    ) throws IOException {
        this.jdbc = jdbc;
        this.idUtil = idUtil;
        this.props = props;
        this.cluster = cluster;
        this.mediaRoot = Path.of(props.mediaDir()).toAbsolutePath().normalize();
        Files.createDirectories(this.mediaRoot);
    }

    public Map<String, Object> upload(
            AuthContext ctx,
            byte[] data,
            String contentType,
            String filename,
            String roomId
    ) throws IOException {
        if (data == null || data.length == 0) {
            throw MatrixException.badRequest("M_BAD_JSON", "Media payload cannot be empty");
        }
        if (data.length > props.maxMediaSizeBytes()) {
            throw MatrixException.tooLarge("File exceeds maximum allowed size of " + props.maxMediaSizeBytes() + " bytes");
        }

        // Enforce per-user storage quota
        Long usedBytes = jdbc.queryForObject(
                "SELECT COALESCE(SUM(file_size), 0) FROM im_media WHERE user_id = ?",
                Long.class,
                ctx.userId()
        );
        long currentUsed = usedBytes == null ? 0L : usedBytes;
        if (currentUsed + data.length > props.userMediaQuotaBytes()) {
            throw MatrixException.tooLarge("User media storage quota exceeded");
        }

        // Optional room binding for custom clients / plaintext room ACL
        String cleanRoomId = (roomId == null || roomId.isBlank()) ? null : roomId.trim();
        if (cleanRoomId != null) {
            List<String> mem = jdbc.query(
                    "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                    (rs, rn) -> rs.getString("membership"),
                    cleanRoomId, ctx.userId()
            );
            if (mem.isEmpty() || !"join".equals(mem.getFirst())) {
                throw MatrixException.forbidden("Cannot bind media to a room you have not joined");
            }
        }

        String mediaId = idUtil.newMediaId();
        String normalizedType = normalizeContentType(contentType);
        String sanitizedName = sanitizeFileName(filename);

        Path dest = mediaRoot.resolve(mediaId).normalize();
        if (!dest.startsWith(mediaRoot)) {
            throw MatrixException.badRequest("M_INVALID_PARAM", "Invalid media path");
        }
        Files.write(dest, data);

        try {
            jdbc.update("""
                    INSERT INTO im_media (media_id, user_id, content_type, file_name, file_size, created_at, room_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, mediaId, ctx.userId(), normalizedType, sanitizedName, (long) data.length,
                    System.currentTimeMillis(), cleanRoomId);
        } catch (RuntimeException | Error ex) {
            try {
                Files.deleteIfExists(dest);
            } catch (IOException ignored) {
                // Best-effort cleanup of orphan media file
            }
            throw ex;
        }

        return Map.of("content_uri", "mxc://" + idUtil.serverName() + "/" + mediaId);
    }

    public MediaResource download(AuthContext ctx, String serverName, String mediaId) throws IOException {
        if (!idUtil.serverName().equals(serverName)) {
            throw MatrixException.notFound("Remote media federation is disabled");
        }
        if (mediaId == null || !MEDIA_ID_PATTERN.matcher(mediaId).matches()) {
            throw MatrixException.notFound("Invalid media ID");
        }

        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT user_id, content_type, file_name, room_id FROM im_media WHERE media_id = ?",
                mediaId
        );
        if (rows.isEmpty()) {
            throw MatrixException.notFound("Media not found: " + mediaId);
        }

        Map<String, Object> row = rows.getFirst();
        String ownerUserId = (String) row.get("user_id");
        String boundRoomId = (String) row.get("room_id");

        // Enforce room-scoped ACL whenever media is bound to a room
        if (boundRoomId != null && !boundRoomId.isBlank() && !ctx.userId().equals(ownerUserId)) {
            List<String> mem = jdbc.query(
                    "SELECT membership FROM im_room_members WHERE room_id = ? AND user_id = ?",
                    (rs, rn) -> rs.getString("membership"),
                    boundRoomId, ctx.userId()
            );
            if (mem.isEmpty() || (!"join".equals(mem.getFirst()) && !"invite".equals(mem.getFirst()))) {
                throw MatrixException.forbidden("You do not have permission to access this media");
            }
        }

        Path file = mediaRoot.resolve(mediaId).normalize();
        if (!file.startsWith(mediaRoot) || !Files.exists(file)) {
            throw MatrixException.notFound("Media file missing");
        }
        return new MediaResource(
                file,
                Files.size(file),
                (String) row.get("content_type"),
                (String) row.get("file_name")
        );
    }

    @Scheduled(cron = "0 30 3 * * *")
    public void cleanupExpiredMedia() {
        int days = props.mediaRetentionDays();
        if (days <= 0) return;
        if (!cluster.tryAcquireLease("cleanup-expired-media", 600)) return;
        long cutoff = System.currentTimeMillis() - (days * 24L * 60 * 60 * 1000);
        List<String> expiredIds = jdbc.query(
                "SELECT media_id FROM im_media WHERE created_at < ?",
                (rs, rn) -> rs.getString("media_id"),
                cutoff
        );
        int deletedFiles = 0;
        for (String id : expiredIds) {
            jdbc.update("DELETE FROM im_media WHERE media_id = ?", id);
            try {
                Path p = mediaRoot.resolve(id).normalize();
                if (p.startsWith(mediaRoot) && Files.deleteIfExists(p)) {
                    deletedFiles++;
                }
            } catch (IOException ignored) {
            }
        }
        if (!expiredIds.isEmpty()) {
            log.info("Expired media cleanup removed {} DB rows and {} files (retention={}d)",
                    expiredIds.size(), deletedFiles, days);
        }
    }

    private String normalizeContentType(String raw) {
        if (raw == null || raw.isBlank()) {
            return MediaType.APPLICATION_OCTET_STREAM_VALUE;
        }
        try {
            MediaType parsed = MediaType.parseMediaType(raw.trim());
            return parsed.getType().toLowerCase() + "/" + parsed.getSubtype().toLowerCase();
        } catch (Exception e) {
            return MediaType.APPLICATION_OCTET_STREAM_VALUE;
        }
    }

    private String sanitizeFileName(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        // Strip path separators, quotes, and ASCII control characters
        String cleaned = raw.replaceAll("[\\r\\n\\x00-\\x1f\\x7f/\\\\\"']", "_").trim();
        if (cleaned.isEmpty()) {
            return null;
        }
        return cleaned.length() > 255 ? cleaned.substring(0, 255) : cleaned;
    }

    public record MediaResource(Path file, long contentLength, String contentType, String fileName) {}
}
