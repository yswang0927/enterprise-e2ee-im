package com.enterprise.matrix.config;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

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
        // 含单引号与带引号占位符的模板应正确转义并格式化
        assertEquals("交叉签名密钥中缺少预期的用法 'master'", l10n.t(
                Locale.SIMPLIFIED_CHINESE, "Missing expected usage '{0}' in cross-signing key", "master"));
        assertEquals("不能将权限阈值 'ban' 修改为高于自身等级", l10n.t(
                Locale.SIMPLIFIED_CHINESE, "Cannot modify power level threshold '{0}' above your own level", "ban"));
        // 未知文本回退原文
        assertEquals("Some future message", l10n.t(Locale.SIMPLIFIED_CHINESE, "Some future message"));
    }

    @Test
    void allExceptionTemplatesAreRegistered() throws Exception {
        Map<String, String> source = load("i18n/bundle.l10n.json");
        Set<String> missing = new HashSet<>();
        Path javaRoot = Path.of("src/main/java");
        Pattern call = Pattern.compile(
                "(?:MatrixException\\.\\w+|MatrixUiaaException\\.passwordChallenge|new MatrixException|recordFailure|l10n\\.t)\\s*\\(");
        Pattern literal = Pattern.compile("\"([^\"]*)\"");
        try (Stream<Path> paths = Files.walk(javaRoot)) {
            for (Path p : paths.filter(x -> x.toString().endsWith(".java")).toList()) {
                String content = Files.readString(p);
                Matcher calls = call.matcher(content);
                while (calls.find()) {
                    int start = calls.end(), depth = 1, i = start;
                    while (i < content.length() && depth > 0) {
                        char c = content.charAt(i);
                        if (c == '(') depth++;
                        else if (c == ')') depth--;
                        i++;
                    }
                    Matcher literals = literal.matcher(content.substring(start, i - 1));
                    while (literals.find()) {
                        String s = literals.group(1);
                        if (s.startsWith("M_")) continue;
                        if (!s.contains(" ") && !s.contains("{0}")) continue;
                        if (!s.matches(".*[A-Za-z]{2}.*")) continue;
                        if (!source.containsKey(s)) missing.add(s);
                    }
                }
            }
        }
        assertTrue(missing.isEmpty(), "以下异常模板未在 bundle.l10n.json 登记: " + missing);
    }

    private Set<String> placeholders(String text) {
        return PLACEHOLDER.matcher(text).results()
                .map(m -> m.group())
                .collect(java.util.stream.Collectors.toSet());
    }
}
