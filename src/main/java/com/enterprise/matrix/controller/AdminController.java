package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.AuditService;
import com.enterprise.matrix.service.AuthService;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import java.util.Map;

/**
 * Enterprise administration endpoints (/_matrix/admin/v1/*).
 * - /bootstrap/status & /bootstrap are publicly accessible ONLY for initial one-time admin setup.
 * - All other endpoints require a valid Bearer token AND ADMIN role enforced by AuthService.requireAdmin().
 */
@RestController
@RequestMapping("/_matrix/admin/v1")
public class AdminController {

    private final AuthService authService;
    private final AuditService auditService;

    public AdminController(AuthService authService, AuditService auditService) {
        this.authService = authService;
        this.auditService = auditService;
    }

    @GetMapping("/bootstrap/status")
    public Map<String, Object> bootstrapStatus() {
        return authService.getAdminBootstrapStatus();
    }

    @PostMapping("/bootstrap")
    public Map<String, Object> bootstrap(@RequestBody(required = false) JsonNode body) {
        return authService.bootstrapAdmin(body);
    }

    @GetMapping("/me")
    public Map<String, Object> me(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return authService.getAdminProfile(ctx);
    }

    @GetMapping("/overview")
    public Map<String, Object> overview(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return authService.adminGetOverview(ctx);
    }

    @GetMapping("/users")
    public Map<String, Object> listUsers(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam(required = false) String search,
            @RequestParam(required = false) Boolean disabled,
            @RequestParam(required = false) String role,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset
    ) {
        return authService.adminListUsers(ctx, search, disabled, role, limit, offset);
    }

    @PostMapping("/users")
    public Map<String, Object> createUser(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        return authService.adminCreateUser(ctx, body);
    }

    @PutMapping("/users/{userId}")
    public Map<String, Object> updateUser(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        return authService.adminUpdateUser(ctx, userId, body);
    }

    @PostMapping("/users/{userId}/reset-password")
    public Map<String, Object> resetPassword(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        authService.adminResetPassword(ctx, userId, body);
        return Map.of();
    }

    @PostMapping("/users/{userId}/unlock")
    public Map<String, Object> unlockUser(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId
    ) {
        authService.adminUnlockUser(ctx, userId);
        return Map.of();
    }

    @GetMapping("/users/{userId}/devices")
    public Map<String, Object> getUserDevices(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId
    ) {
        return authService.adminGetUserDevices(ctx, userId);
    }

    @DeleteMapping("/users/{userId}/devices/{deviceId}")
    public Map<String, Object> revokeUserDevice(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String deviceId
    ) {
        authService.adminRevokeUserDevice(ctx, userId, deviceId);
        return Map.of();
    }

    @GetMapping("/rooms")
    public Map<String, Object> listRooms(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam(required = false) String search,
            @RequestParam(name = "is_direct", required = false) Boolean isDirect,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset
    ) {
        return authService.adminListRooms(ctx, search, isDirect, limit, offset);
    }

    @GetMapping("/audit-logs")
    public Map<String, Object> listAuditLogs(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam(name = "actor", required = false) String actorUserId,
            @RequestParam(required = false) String action,
            @RequestParam(name = "target", required = false) String targetId,
            @RequestParam(required = false) String outcome,
            @RequestParam(name = "since_ts", required = false) Long sinceTs,
            @RequestParam(name = "until_ts", required = false) Long untilTs,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset
    ) {
        authService.requireAdmin(ctx);
        return auditService.queryAuditLogs(actorUserId, action, targetId, outcome, sinceTs, untilTs, limit, offset);
    }
}
