package com.enterprise.matrix.controller;

import com.enterprise.matrix.config.MatrixProperties;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
public class DiscoveryController {

    private final MatrixProperties props;

    public DiscoveryController(MatrixProperties props) {
        this.props = props;
    }

    @GetMapping("/.well-known/matrix/client")
    public Map<String, Object> wellKnown() {
        return Map.of("m.homeserver", Map.of("base_url", props.publicBaseUrl()));
    }

    @GetMapping("/_matrix/client/versions")
    public Map<String, Object> versions() {
        return Map.of(
                "versions", List.of(
                        "r0.6.1", "v1.1", "v1.2", "v1.3", "v1.4",
                        "v1.5", "v1.6", "v1.7", "v1.8", "v1.9", "v1.10", "v1.11"
                ),
                "unstable_features", Map.of(
                        "org.matrix.e2e_cross_signing", true
                )
        );
    }

    @GetMapping({"/_matrix/client/v3/capabilities", "/_matrix/client/r0/capabilities"})
    public Map<String, Object> capabilities() {
        return Map.of("capabilities", Map.of(
                "m.change_password", Map.of("enabled", true),
                "m.room_versions", Map.of("default", "11", "available", Map.of("11", "stable"))
        ));
    }
}
