package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.KeyService;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.JsonNode;

import java.util.Map;

@RestController
@RequestMapping({"/_matrix/client/v3", "/_matrix/client/r0"})
public class KeyController {

    private final KeyService keyService;

    public KeyController(KeyService keyService) {
        this.keyService = keyService;
    }

    @PostMapping("/keys/upload")
    public Map<String, Object> uploadKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        return keyService.uploadKeys(ctx, body);
    }

    @PostMapping("/keys/query")
    public Map<String, Object> queryKeys(@RequestBody JsonNode body) {
        return keyService.queryKeys(body);
    }

    @PostMapping("/keys/claim")
    public Map<String, Object> claimKeys(@RequestBody JsonNode body) {
        return keyService.claimKeys(body);
    }

    @GetMapping("/keys/changes")
    public Map<String, Object> keyChanges(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam("from") long from,
            @RequestParam("to") long to
    ) {
        return keyService.getKeyChanges(ctx, from, to);
    }

    @PostMapping("/keys/device_signing/upload")
    public Map<String, Object> uploadDeviceSigningKeys(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        keyService.uploadCrossSigningKeys(ctx, body);
        return Map.of();
    }

    @PostMapping("/keys/signatures/upload")
    public Map<String, Object> uploadSignatures(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestBody JsonNode body
    ) {
        return keyService.uploadSignatures(ctx, body);
    }

    @PutMapping("/sendToDevice/{eventType}/{txnId}")
    public Map<String, Object> sendToDevice(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @PathVariable String eventType,
            @PathVariable String txnId,
            @RequestBody JsonNode body
    ) {
        keyService.sendToDevice(ctx, eventType, txnId, body);
        return Map.of();
    }
}
