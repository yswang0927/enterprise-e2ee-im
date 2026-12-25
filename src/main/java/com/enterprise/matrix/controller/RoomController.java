package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.EphemeralService;
import com.enterprise.matrix.service.RoomService;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping({"/_matrix/client/v3", "/_matrix/client/r0", "/_matrix/client/v1"})
public class RoomController {

    private final RoomService roomService;
    private final EphemeralService ephemeralService;

    public RoomController(RoomService roomService, EphemeralService ephemeralService) {
        this.roomService = roomService;
        this.ephemeralService = ephemeralService;
    }

    @PostMapping("/createRoom")
    public Map<String, Object> createRoom(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        return roomService.createRoom(ctx, body);
    }

    @GetMapping("/joined_rooms")
    public Map<String, Object> joinedRooms(@RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx) {
        return roomService.getJoinedRoomIds(ctx);
    }

    @PostMapping({"/rooms/{roomId}/join", "/join/{roomId}"})
    public Map<String, Object> joinRoom(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId
    ) {
        return roomService.joinRoom(ctx, roomId);
    }

    @PostMapping("/rooms/{roomId}/invite")
    public Map<String, Object> invite(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @RequestBody JsonNode body
    ) {
        roomService.inviteUser(ctx, roomId, body.path("user_id").asString(""));
        return Map.of();
    }

    @PostMapping("/rooms/{roomId}/leave")
    public Map<String, Object> leave(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId
    ) {
        roomService.leaveRoom(ctx, roomId);
        return Map.of();
    }

    @PostMapping("/rooms/{roomId}/forget")
    public Map<String, Object> forget(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId
    ) {
        roomService.forgetRoom(ctx, roomId);
        return Map.of();
    }

    @PostMapping("/rooms/{roomId}/kick")
    public Map<String, Object> kick(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @RequestBody JsonNode body
    ) {
        roomService.kickUser(ctx, roomId, body.path("user_id").asString(""), body.path("reason").asString(""));
        return Map.of();
    }

    @PutMapping("/rooms/{roomId}/send/{eventType}/{txnId}")
    public Map<String, Object> sendEvent(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventType,
            @PathVariable String txnId,
            @RequestBody JsonNode body
    ) {
        return roomService.sendMessageEvent(ctx, roomId, eventType, txnId, body);
    }

    @PutMapping("/rooms/{roomId}/redact/{eventId}/{txnId}")
    public Map<String, Object> redactEventWithTxn(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @PathVariable String txnId,
            @RequestBody(required = false) JsonNode body
    ) {
        return roomService.redactEvent(ctx, roomId, eventId, txnId, body);
    }

    @PostMapping("/rooms/{roomId}/redact/{eventId}")
    public Map<String, Object> redactEvent(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @RequestBody(required = false) JsonNode body
    ) {
        return roomService.redactEvent(ctx, roomId, eventId, null, body);
    }

    @PutMapping("/rooms/{roomId}/state/{eventType}")
    public Map<String, Object> sendStateEventEmptyKey(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventType,
            @RequestBody JsonNode body
    ) {
        return roomService.sendStateEvent(ctx, roomId, eventType, "", body);
    }

    @PutMapping("/rooms/{roomId}/state/{eventType}/{stateKey}")
    public Map<String, Object> sendStateEvent(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventType,
            @PathVariable String stateKey,
            @RequestBody JsonNode body
    ) {
        return roomService.sendStateEvent(ctx, roomId, eventType, stateKey, body);
    }

    @GetMapping("/rooms/{roomId}/state")
    public List<Map<String, Object>> getRoomState(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId
    ) {
        return roomService.getCurrentRoomState(ctx, roomId);
    }

    @GetMapping("/rooms/{roomId}/state/{eventType}")
    public JsonNode getRoomStateByType(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventType
    ) {
        return roomService.getStateEventContent(ctx, roomId, eventType, "");
    }

    @GetMapping("/rooms/{roomId}/state/{eventType}/{stateKey}")
    public JsonNode getRoomStateByTypeAndKey(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventType,
            @PathVariable String stateKey
    ) {
        return roomService.getStateEventContent(ctx, roomId, eventType, stateKey);
    }

    @GetMapping("/rooms/{roomId}/event/{eventId}")
    public Map<String, Object> getEvent(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId
    ) {
        return roomService.getEvent(ctx, roomId, eventId);
    }

    @GetMapping("/rooms/{roomId}/context/{eventId}")
    public Map<String, Object> getEventContext(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @RequestParam(defaultValue = "10") int limit
    ) {
        return roomService.getEventContext(ctx, roomId, eventId, limit);
    }

    @GetMapping("/rooms/{roomId}/relations/{eventId}")
    public Map<String, Object> getEventRelations(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @RequestParam(required = false) String from,
            @RequestParam(defaultValue = "b") String dir,
            @RequestParam(defaultValue = "50") int limit
    ) {
        return roomService.getEventRelations(ctx, roomId, eventId, null, null, from, dir, limit);
    }

    @GetMapping("/rooms/{roomId}/relations/{eventId}/{relType}")
    public Map<String, Object> getEventRelationsByRelType(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @PathVariable String relType,
            @RequestParam(required = false) String from,
            @RequestParam(defaultValue = "b") String dir,
            @RequestParam(defaultValue = "50") int limit
    ) {
        return roomService.getEventRelations(ctx, roomId, eventId, relType, null, from, dir, limit);
    }

    @GetMapping("/rooms/{roomId}/relations/{eventId}/{relType}/{eventType}")
    public Map<String, Object> getEventRelationsByRelAndEventType(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String eventId,
            @PathVariable String relType,
            @PathVariable String eventType,
            @RequestParam(required = false) String from,
            @RequestParam(defaultValue = "b") String dir,
            @RequestParam(defaultValue = "50") int limit
    ) {
        return roomService.getEventRelations(ctx, roomId, eventId, relType, eventType, from, dir, limit);
    }

    @GetMapping("/rooms/{roomId}/members")
    public Map<String, Object> getRoomMembers(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @RequestParam(required = false) String membership,
            @RequestParam(name = "not_membership", required = false) String notMembership
    ) {
        return roomService.getRoomMembers(ctx, roomId, membership, notMembership);
    }

    @GetMapping("/rooms/{roomId}/joined_members")
    public Map<String, Object> getJoinedMembers(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId
    ) {
        return roomService.getJoinedMembers(ctx, roomId);
    }

    @GetMapping("/rooms/{roomId}/messages")
    public Map<String, Object> getMessages(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @RequestParam(required = false) String from,
            @RequestParam(defaultValue = "b") String dir,
            @RequestParam(defaultValue = "50") int limit
    ) {
        return roomService.getMessages(ctx, roomId, from, dir, limit);
    }

    @PostMapping("/rooms/{roomId}/receipt/{receiptType}/{eventId}")
    public Map<String, Object> sendReceipt(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String receiptType,
            @PathVariable String eventId,
            @RequestBody(required = false) JsonNode body
    ) {
        String threadId = (body != null && body.isObject()) ? body.path("thread_id").asString("main") : "main";
        ephemeralService.sendReceipt(ctx, roomId, receiptType, eventId, threadId);
        return Map.of();
    }

    @PostMapping("/rooms/{roomId}/read_markers")
    public Map<String, Object> readMarkers(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @RequestBody(required = false) JsonNode body
    ) {
        ephemeralService.updateReadMarkers(ctx, roomId, body);
        return Map.of();
    }

    @PutMapping("/rooms/{roomId}/typing/{userId}")
    public Map<String, Object> typing(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String roomId,
            @PathVariable String userId,
            @RequestBody JsonNode body
    ) {
        boolean isTyping = body.path("typing").asBoolean(false);
        long timeoutMs = body.path("timeout").asLong(30_000L);
        ephemeralService.setTyping(ctx, roomId, userId, isTyping, timeoutMs);
        return Map.of();
    }
}
