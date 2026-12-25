package com.enterprise.matrix.config;

import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Spring Boot 4 readiness health indicator verifying media storage directory accessibility.
 */
@Component("mediaStorage")
public class MediaStorageHealthIndicator implements HealthIndicator {

    private final Path mediaRoot;

    public MediaStorageHealthIndicator(MatrixProperties props) {
        this.mediaRoot = Path.of(props.mediaDir()).toAbsolutePath().normalize();
    }

    @Override
    public Health health() {
        try {
            boolean exists = Files.isDirectory(mediaRoot);
            boolean writable = exists && Files.isWritable(mediaRoot);
            long usableBytes = exists ? Files.getFileStore(mediaRoot).getUsableSpace() : 0L;
            Health.Builder builder = (exists && writable) ? Health.up() : Health.down();
            return builder
                    .withDetail("path", mediaRoot.toString())
                    .withDetail("writable", writable)
                    .withDetail("usableBytes", usableBytes)
                    .build();
        } catch (Exception ex) {
            return Health.down(ex).withDetail("path", mediaRoot.toString()).build();
        }
    }
}
