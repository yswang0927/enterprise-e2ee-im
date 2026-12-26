package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.AuthService;
import com.enterprise.matrix.service.EphemeralService;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping({"/_matrix/client/v3", "/_matrix/client/r0"})
public class AuthController {

    private final AuthService authService;
    private final EphemeralService ephemeralService;

    public AuthController(AuthService authService, EphemeralService ephemeralService) {
        this.authService = authService;
        this.ephemeralService = ephemeralService;
    }

    @GetMapping("/login")
    public Map<String, Object> loginFlows() {
        return Map.of("flows", List.of(Map.of("type", "m.login.password")));
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody JsonNode body) {
        return authService.login(body);
    }

    @GetMapping("/register/available")
    public Map<String, Object> registerAvailable(@RequestParam("username") String username) {
        return authService.checkUsernameAvailable(username);
    }

    @PostMapping("/register")
    public Map<String, Object> register(@RequestBody(required = false) JsonNode body) {
        return authService.register(body);
    }

    @PostMapping("/account/password")
    public Map<String, Object> changePassword(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        authService.changePassword(ctx, body);
        return Map.of();
    }

    @PostMapping("/account/deactivate")
    public Map<String, Object> deactivate(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody(required = false) JsonNode body
    ) {
        return authService.deactivateAccount(ctx, body);
    }

    @PostMapping("/logout")
    public Map<String, Object> logout(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        authService.logout(ctx);
        return Map.of();
    }

    @PostMapping("/logout/all")
    public Map<String, Object> logoutAll(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        authService.logoutAll(ctx);
        return Map.of();
    }

    @GetMapping("/account/whoami")
    public Map<String, Object> whoami(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return Map.of("user_id", ctx.userId(), "device_id", ctx.deviceId());
    }

    @GetMapping("/profile/{userId}")
    public Map<String, Object> profile(@PathVariable String userId) {
        return authService.getProfile(userId);
    }

    @GetMapping("/profile/{userId}/displayname")
    public Map<String, Object> getDisplayName(@PathVariable String userId) {
        return Map.of("displayname", authService.getProfile(userId).get("displayname"));
    }

    @PutMapping("/profile/{userId}/displayname")
    public Map<String, Object> updateDisplayName(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        authService.updateDisplayName(ctx, userId, body.path("displayname").asString(""));
        return Map.of();
    }

    @GetMapping("/profile/{userId}/avatar_url")
    public Map<String, Object> getAvatarUrl(@PathVariable String userId) {
        Object url = authService.getProfile(userId).get("avatar_url");
        return url != null ? Map.of("avatar_url", url) : Map.of();
    }

    @PutMapping("/profile/{userId}/avatar_url")
    public Map<String, Object> updateAvatarUrl(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        authService.updateAvatarUrl(ctx, userId, body.path("avatar_url").asString(""));
        return Map.of();
    }

    @PostMapping("/user_directory/search")
    public Map<String, Object> searchUsers(@RequestBody JsonNode body) {
        String term = body.path("search_term").asString("");
        int limit = body.path("limit").asInt(50);
        return authService.searchUsers(term, limit);
    }

    @GetMapping("/devices")
    public Map<String, Object> listDevices(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return authService.listDevices(ctx);
    }

    @PutMapping("/devices/{deviceId}")
    public Map<String, Object> updateDevice(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String deviceId,
            @RequestBody JsonNode body
    ) {
        authService.updateDeviceDisplayName(ctx, deviceId, body.path("display_name").asString(""));
        return Map.of();
    }

    @DeleteMapping("/devices/{deviceId}")
    public Map<String, Object> deleteDevice(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String deviceId
    ) {
        authService.deleteDevice(ctx, deviceId);
        return Map.of();
    }

    @PostMapping("/user/{userId}/filter")
    public Map<String, Object> createFilter(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody(required = false) JsonNode body
    ) {
        return authService.createFilter(ctx, userId, body);
    }

    @GetMapping("/user/{userId}/filter/{filterId}")
    public JsonNode getFilter(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String filterId
    ) {
        return authService.getFilter(ctx, userId, filterId);
    }

    @GetMapping("/presence/{userId}/status")
    public Map<String, Object> getPresence(@PathVariable String userId) {
        return ephemeralService.getPresence(userId);
    }

    @PutMapping("/presence/{userId}/status")
    public Map<String, Object> setPresence(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        ephemeralService.setPresence(
                ctx,
                userId,
                body.path("presence").asString("online"),
                body.path("status_msg").asString("")
        );
        return Map.of();
    }

    @GetMapping({"/pushrules/", "/pushrules"})
    public Map<String, Object> pushRules(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        List<Map<String, Object>> overrideRules = List.of(
                rule(".m.rule.master", false, List.of(), List.of()),
                rule(".m.rule.suppress_notices", true, List.of("dont_notify"), List.of(
                        Map.of("kind", "event_match", "key", "content.msgtype", "pattern", "m.notice")
                )),
                rule(".m.rule.invite_for_me", true, List.of("notify"), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.member"),
                        Map.of("kind", "event_match", "key", "content.membership", "pattern", "invite")
                )),
                rule(".m.rule.member_event", true, List.of(), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.member")
                )),
                rule(".m.rule.is_user_mention", true, List.of("notify", Map.of("set_tweak", "highlight")), List.of(
                        Map.of("kind", "event_property_contains", "key", "content.m\\.mentions.user_ids", "value", ctx.userId())
                )),
                rule(".m.rule.is_room_mention", true, List.of("notify", Map.of("set_tweak", "highlight")), List.of(
                        Map.of("kind", "event_property_is", "key", "content.m\\.mentions.room", "value", true)
                )),
                rule(".m.rule.contains_display_name", true, List.of(
                        "notify",
                        Map.of("set_tweak", "sound", "value", "default"),
                        Map.of("set_tweak", "highlight")
                ), List.of(
                        Map.of("kind", "contains_display_name")
                )),
                rule(".m.rule.roomnotif", true, List.of("notify", Map.of("set_tweak", "highlight")), List.of(
                        Map.of("kind", "event_match", "key", "content.body", "pattern", "@room")
                )),
                rule(".m.rule.tombstone", true, List.of("notify", Map.of("set_tweak", "highlight")), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.tombstone"),
                        Map.of("kind", "event_match", "key", "state_key", "pattern", "")
                )),
                rule(".m.rule.reaction", true, List.of(), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.reaction")
                )),
                rule(".m.rule.room.server_acl", true, List.of(), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.server_acl"),
                        Map.of("kind", "event_match", "key", "state_key", "pattern", "")
                )),
                rule(".org.matrix.msc3786.rule.room.server_acl", true, List.of(), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.server_acl"),
                        Map.of("kind", "event_match", "key", "state_key", "pattern", "")
                )),
                rule(".m.rule.suppress_edits", true, List.of(), List.of(
                        Map.of("kind", "event_property_is", "key", "content.m\\.relates_to.rel_type", "value", "m.replace")
                ))
        );

        List<Map<String, Object>> underrideRules = List.of(
                rule(".m.rule.call", true, List.of("notify"), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.call.invite")
                )),
                rule(".org.matrix.msc3914.rule.room.call", true, List.of("notify"), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "org.matrix.msc3401.call")
                )),
                rule(".m.rule.encrypted_room_one_to_one", true, List.of("notify"), List.of(
                        Map.of("kind", "room_member_count", "is", "2"),
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.encrypted")
                )),
                rule(".m.rule.room_one_to_one", true, List.of("notify"), List.of(
                        Map.of("kind", "room_member_count", "is", "2"),
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.message")
                )),
                rule(".m.rule.message", true, List.of("notify"), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.message")
                )),
                rule(".m.rule.encrypted", true, List.of("notify"), List.of(
                        Map.of("kind", "event_match", "key", "type", "pattern", "m.room.encrypted")
                ))
        );

        return Map.of("global", Map.of(
                "content", List.of(),
                "override", overrideRules,
                "room", List.of(),
                "sender", List.of(),
                "underride", underrideRules
        ));
    }

    private Map<String, Object> rule(
            String ruleId,
            boolean enabled,
            List<Object> actions,
            List<Map<String, Object>> conditions
    ) {
        return Map.of(
                "rule_id", ruleId,
                "default", true,
                "enabled", enabled,
                "actions", actions,
                "conditions", conditions
        );
    }

    @GetMapping("/user/{userId}/account_data/{type}")
    public JsonNode getAccountData(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String type
    ) {
        return authService.getAccountData(ctx, userId, "", type);
    }

    @PutMapping("/user/{userId}/account_data/{type}")
    public Map<String, Object> putAccountData(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String type,
            @RequestBody JsonNode body
    ) {
        authService.putAccountData(ctx, userId, "", type, body);
        return Map.of();
    }

    @GetMapping("/user/{userId}/rooms/{roomId}/account_data/{type}")
    public JsonNode getRoomAccountData(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String roomId,
            @PathVariable String type
    ) {
        return authService.getAccountData(ctx, userId, roomId, type);
    }

    @PutMapping("/user/{userId}/rooms/{roomId}/account_data/{type}")
    public Map<String, Object> putRoomAccountData(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String roomId,
            @PathVariable String type,
            @RequestBody JsonNode body
    ) {
        authService.putAccountData(ctx, userId, roomId, type, body);
        return Map.of();
    }

    @GetMapping("/user/{userId}/rooms/{roomId}/tags")
    public JsonNode getRoomTags(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String roomId
    ) {
        return authService.getRoomTags(ctx, userId, roomId);
    }

    @PutMapping("/user/{userId}/rooms/{roomId}/tags/{tag}")
    public Map<String, Object> putRoomTag(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String roomId,
            @PathVariable String tag,
            @RequestBody(required = false) JsonNode body
    ) {
        authService.putRoomTag(ctx, userId, roomId, tag, body);
        return Map.of();
    }

    @DeleteMapping("/user/{userId}/rooms/{roomId}/tags/{tag}")
    public Map<String, Object> deleteRoomTag(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String userId,
            @PathVariable String roomId,
            @PathVariable String tag
    ) {
        authService.deleteRoomTag(ctx, userId, roomId, tag);
        return Map.of();
    }
}
