package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.RoomKeyBackupService;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import java.util.Map;

@RestController
@RequestMapping({"/_matrix/client/v3/room_keys", "/_matrix/client/r0/room_keys"})
public class RoomKeyBackupController {

    private final RoomKeyBackupService backupService;

    public RoomKeyBackupController(RoomKeyBackupService backupService) {
        this.backupService = backupService;
    }

    @PostMapping("/version")
    public Map<String, Object> createVersion(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        return backupService.createVersion(ctx, body);
    }

    @GetMapping("/version")
    public Map<String, Object> getLatestVersion(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return backupService.getLatestVersion(ctx);
    }

    @GetMapping("/version/{version}")
    public Map<String, Object> getVersion(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String version
    ) {
        return backupService.getVersion(ctx, version);
    }

    @PutMapping("/version/{version}")
    public Map<String, Object> updateVersion(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String version,
            @RequestBody JsonNode body
    ) {
        backupService.updateVersion(ctx, version, body);
        return Map.of();
    }

    @DeleteMapping("/version/{version}")
    public Map<String, Object> deleteVersion(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String version
    ) {
        backupService.deleteVersion(ctx, version);
        return Map.of();
    }

    @PutMapping("/keys")
    public Map<String, Object> putAllKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @RequestBody JsonNode body
    ) {
        return backupService.putAllKeys(ctx, version, body);
    }

    @PutMapping("/keys/{roomId}")
    public Map<String, Object> putRoomKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId,
            @RequestBody JsonNode body
    ) {
        return backupService.putRoomKeys(ctx, version, roomId, body);
    }

    @PutMapping("/keys/{roomId}/{sessionId}")
    public Map<String, Object> putSessionKey(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId,
            @PathVariable String sessionId,
            @RequestBody JsonNode body
    ) {
        return backupService.putSessionKey(ctx, version, roomId, sessionId, body);
    }

    @GetMapping("/keys")
    public Map<String, Object> getAllKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version
    ) {
        return backupService.getAllKeys(ctx, version);
    }

    @GetMapping("/keys/{roomId}")
    public Map<String, Object> getRoomKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId
    ) {
        return backupService.getRoomKeys(ctx, version, roomId);
    }

    @GetMapping("/keys/{roomId}/{sessionId}")
    public Map<String, Object> getSessionKey(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId,
            @PathVariable String sessionId
    ) {
        return backupService.getSessionKey(ctx, version, roomId, sessionId);
    }

    @DeleteMapping("/keys")
    public Map<String, Object> deleteAllKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version
    ) {
        return backupService.deleteKeys(ctx, version, null, null);
    }

    @DeleteMapping("/keys/{roomId}")
    public Map<String, Object> deleteRoomKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId
    ) {
        return backupService.deleteKeys(ctx, version, roomId, null);
    }

    @DeleteMapping("/keys/{roomId}/{sessionId}")
    public Map<String, Object> deleteSessionKey(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("version") String version,
            @PathVariable String roomId,
            @PathVariable String sessionId
    ) {
        return backupService.deleteKeys(ctx, version, roomId, sessionId);
    }
}
