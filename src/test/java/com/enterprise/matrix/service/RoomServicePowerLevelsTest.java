package com.enterprise.matrix.service;

import com.enterprise.matrix.config.MatrixException;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.*;

class RoomServicePowerLevelsTest {

    private final JsonMapper jsonMapper = new JsonMapper();

    @Test
    void rejectsRaisingAnotherUserAboveActorLevel() {
        JsonNode oldPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":100,"@mod:im.local":50},"state_default":50,"kick":50,"ban":50,"redact":50}
                """);
        JsonNode newPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":100,"@mod:im.local":50,"@bob:im.local":80},"state_default":50,"kick":50,"ban":50,"redact":50}
                """);
        assertThrows(MatrixException.class, () ->
                RoomService.validatePowerLevelsUpdate("@mod:im.local", 50, oldPl, newPl));
    }

    @Test
    void rejectsModifyingHigherLevelUser() {
        JsonNode oldPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":100,"@mod:im.local":50},"state_default":50}
                """);
        JsonNode newPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":20,"@mod:im.local":50},"state_default":50}
                """);
        assertThrows(MatrixException.class, () ->
                RoomService.validatePowerLevelsUpdate("@mod:im.local", 50, oldPl, newPl));
    }

    @Test
    void rejectsRaisingTopLevelThresholdAboveActorLevel() {
        JsonNode oldPl = jsonMapper.readTree("""
                {"users":{"@mod:im.local":50},"state_default":50,"kick":50}
                """);
        JsonNode newPl = jsonMapper.readTree("""
                {"users":{"@mod:im.local":50},"state_default":50,"kick":75}
                """);
        assertThrows(MatrixException.class, () ->
                RoomService.validatePowerLevelsUpdate("@mod:im.local", 50, oldPl, newPl));
    }

    @Test
    void allowsValidPowerLevelAdjustmentWithinActorLevel() {
        JsonNode oldPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":100,"@mod:im.local":50},"state_default":50,"kick":50,"ban":50,"redact":50}
                """);
        JsonNode newPl = jsonMapper.readTree("""
                {"users":{"@admin:im.local":100,"@mod:im.local":50,"@bob:im.local":30},"state_default":50,"kick":50,"ban":50,"redact":50}
                """);
        assertDoesNotThrow(() ->
                RoomService.validatePowerLevelsUpdate("@mod:im.local", 50, oldPl, newPl));
    }
}
