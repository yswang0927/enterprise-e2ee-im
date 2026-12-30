package com.enterprise.matrix.config;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

import java.io.InputStream;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;

class L10nTest {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\d+\\}");
    private final JsonMapper mapper = JsonMapper.builder().build();

    private Map<String, String> load(String path) throws Exception {
        try (InputStream in = new ClassPathResource(path).getInputStream()) {
            return mapper.readValue(in, new TypeReference<>() {});
        }
    }

    @Test
    void sourceBundleIsIdentityMapping() throws Exception {
        Map<String, String> source = load("i18n/bundle.l10n.json");
        assertFalse(source.isEmpty());
        for (Map.Entry<String, String> e : source.entrySet()) {
            assertEquals(e.getKey(), e.getValue(), "源语言登记表要求键与值相同: " + e.getKey());
        }
    }

    @Test
    void zhCnBundleCoversAllSourceKeysWithMatchingPlaceholders() throws Exception {
        Map<String, String> source = load("i18n/bundle.l10n.json");
        Map<String, String> zh = load("i18n/bundle.l10n.zh-cn.json");

        assertEquals(source.keySet(), zh.keySet(), "中文译文键集合应与源登记表完全一致");
        for (String key : source.keySet()) {
            assertEquals(placeholders(key), placeholders(zh.get(key)),
                    "译文占位符与原文不一致: " + key);
        }
    }

    @Test
    void translatesEnglishAndChineseAndFormatsArgs() {
        L10n l10n = new L10n(mapper);

        assertEquals("Invalid username or password", l10n.t(Locale.ENGLISH, "Invalid username or password"));
        assertEquals("用户名或密码错误", l10n.t(Locale.SIMPLIFIED_CHINESE, "Invalid username or password"));
        assertEquals("用户名已被占用：alice",
                l10n.t(Locale.SIMPLIFIED_CHINESE, "Username is already taken: {0}", "alice"));
        assertEquals("密码长度至少为 8 个字符",
                l10n.t(Locale.SIMPLIFIED_CHINESE, "Password must be at least {0} characters long", 8));
        // 未知文本回退原文
        assertEquals("Some future message", l10n.t(Locale.SIMPLIFIED_CHINESE, "Some future message"));
    }

    private Set<String> placeholders(String text) {
        return PLACEHOLDER.matcher(text).results()
                .map(m -> m.group())
                .collect(java.util.stream.Collectors.toSet());
    }
}
