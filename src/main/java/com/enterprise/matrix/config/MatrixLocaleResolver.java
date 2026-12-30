package com.enterprise.matrix.config;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.LocaleResolver;

import java.util.Enumeration;
import java.util.Locale;

/**
 * 解析请求语言，优先级：
 * 1. URL 查询参数 ?lang=（如 ?lang=zh、?lang=zh-CN、?lang=en）
 * 2. Accept-Language 请求头
 * 3. 默认英文 Locale.ENGLISH
 *
 * 目前支持英文（默认）与中文（zh / zh-CN / zh-TW 等 zh 变体）。
 * 供 @ExceptionHandler 的 Locale 参数及 L10n 使用。
 */
@Component("localeResolver")
public class MatrixLocaleResolver implements LocaleResolver {

    @Override
    public Locale resolveLocale(HttpServletRequest request) {
        String langParam = request.getParameter("lang");
        if (langParam != null && !langParam.isBlank()) {
            Locale fromParam = parseSupported(langParam.trim().replace('_', '-'));
            if (fromParam != null) return fromParam;
        }

        Enumeration<Locale> requested = request.getLocales();
        if (requested != null) {
            while (requested.hasMoreElements()) {
                Locale candidate = requested.nextElement();
                Locale supported = parseSupported(candidate.toLanguageTag());
                if (supported != null) return supported;
            }
        }
        return Locale.ENGLISH;
    }

    @Override
    public void setLocale(HttpServletRequest request, HttpServletResponse response, Locale locale) {
        // 语言由请求参数 / 请求头决定，不写入 session 或 cookie
    }

    private Locale parseSupported(String languageTag) {
        try {
            Locale parsed = Locale.forLanguageTag(languageTag);
            String lang = parsed.getLanguage().toLowerCase(Locale.ROOT);
            if (lang.equals("zh")) {
                return Locale.SIMPLIFIED_CHINESE;
            }
            if (lang.equals("en")) {
                return Locale.ENGLISH;
            }
            return null;
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }
}
