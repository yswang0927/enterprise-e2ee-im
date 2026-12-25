package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.AuthContext;
import com.enterprise.matrix.service.SyncService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.context.request.async.DeferredResult;

import java.util.Map;

@RestController
@RequestMapping({"/_matrix/client/v3", "/_matrix/client/r0"})
public class SyncController {

    private final SyncService syncService;

    public SyncController(SyncService syncService) {
        this.syncService = syncService;
    }

    @GetMapping("/sync")
    public DeferredResult<ResponseEntity<Map<String, Object>>> sync(
            @RequestAttribute(AuthContext.REQUEST_ATTR) AuthContext ctx,
            @RequestParam(required = false) String filter,
            @RequestParam(required = false) String since,
            @RequestParam(defaultValue = "0") long timeout,
            @RequestParam(name = "set_presence", required = false) String setPresence
    ) {
        return syncService.sync(ctx, filter, since, timeout, setPresence);
    }
}
