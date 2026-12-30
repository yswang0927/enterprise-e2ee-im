package com.enterprise.matrix.config;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.json.JsonMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.InputStream;
import java.text.MessageFormat;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * VS Code l10n 风格的本地化工具：英文源文本即 key。
 *
 * 业务代码直接以英文原句作为 message 模板（动态值用 {0}、{1} 占位符），
 * 无需维护抽象 key 名。翻译资源为 JSON（i18n/bundle.l10n.&lt;lang&gt;.json），
 * 键为英文源文本、值为译文。请求语言命中则用译文，否则回退英文源文本，
 * 再用 MessageFormat 填充占位符。默认语言为英文。
 */
@Component
public class L10n {

    private static final Logger log = LoggerFactory.getLogger(L10n.class);

    private final Map<String, Map<String, String>> bundles = new HashMap<>();
    private final JsonMapper jsonMapper;

    public L10n(JsonMapper jsonMapper) {
        this.jsonMapper = jsonMapper;
        loadBundle("zh-cn", "i18n/bundle.l10n.zh-cn.json");
    }

    private void loadBundle(String lang, String classpath) {
        try (InputStream in = new ClassPathResource(classpath).getInputStream()) {
            Map<String, String> entries = jsonMapper.readValue(in, new TypeReference<>() {});
            bundles.put(lang, entries);
            log.info("Loaded l10n bundle [{}] with {} entries", lang, entries.size());
        } catch (Exception ex) {
            log.warn("Failed to load l10n bundle [{}]: {}", classpath, ex.getMessage());
        }
    }

    /**
     * 按请求语言翻译源文本并填充参数。
     *
     * @param locale 请求语言（由 LocaleResolver 解析）
     * @param source 英文源文本模板（可含 {0} 等占位符）
     * @param args   MessageFormat 参数，可为空
     * @return 本地化后的文案；无匹配译文时回退英文源文本
     */
    public String t(Locale locale, String source, Object... args) {
        if (source == null) return null;
        String template = lookup(locale, source);
        if (args == null || args.length == 0) {
            return template;
        }
        try {
            // MessageFormat 把单个 ' 视为转义符，而英文原文常含 apostrophe 或 '{0}' 形式的占位符；
            // 将裸单引号翻倍为 ''，使其作为字面单引号，保证 {0} 等占位符正常替换。
            String escaped = template.replace("'", "''");
            return new MessageFormat(escaped, localeForFormat(locale)).format(args);
        } catch (IllegalArgumentException ex) {
            log.warn("Failed to format l10n message [{}]: {}", template, ex.getMessage());
            return template;
        }
    }

    private String lookup(Locale locale, String source) {
        if (locale == null) return source;
        String lang = locale.getLanguage().toLowerCase(Locale.ROOT);
        // 中文各变体（zh-CN / zh-TW / zh）统一使用 zh-cn 译文包
        String bundleKey = lang.equals("zh") ? "zh-cn" : lang;
        Map<String, String> bundle = bundles.get(bundleKey);
        if (bundle == null) return source;
        String translated = bundle.get(source);
        return translated != null ? translated : source;
    }

    private Locale localeForFormat(Locale locale) {
        // MessageFormat 用 Locale.ROOT 时数字格式为通用格式，避免受请求语言影响（如中文数字分组）
        return Locale.ROOT;
    }
}
