import { createContext, useState, useEffect, useContext, useCallback } from "react";

import en from "./en";
import zhCN from "./zh-CN";

// 1. 聚合语言包（仅 en 与 zh-CN，与后端 MatrixLocaleResolver / L10n 对齐）
const dictionaries = {
    'en': en,
    'zh-CN': zhCN,
};

// 存储在 localStorage 中的 key 名称
const LANG_STORAGE_KEY = 'e2ee_im_l10n_lang';

// 当前生效语言，供全局 fetch 注入 Accept-Language 与后端联动
let activeLang = 'zh-CN';

// 统一归一化语言代码：兼容 zh_CN / zh-CN / en_US 等写法
function normalizeLang(raw) {
    if (typeof raw !== 'string') return null;
    const dash = raw.trim().replace(/_/g, '-');
    if (dash in dictionaries) return dash;
    const short = dash.split('-')[0];
    if (short in dictionaries) return short;
    return null;
}

// 打通前后端语言联动：所有 fetch 自动携带 Accept-Language（后端 MatrixLocaleResolver 读取）
// Accept-Language 属 CORS 安全头，不会触发预检；调用方已显式设置时不覆盖。
if (typeof window !== 'undefined' && !window.__l10nFetchPatched) {
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
        const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has('Accept-Language')) {
            headers.set('Accept-Language', activeLang);
        }
        return originalFetch(input, { ...init, headers });
    };
    window.__l10nFetchPatched = true;
}

// 2. 创建 Context
const L10nContext = createContext(null);

export function L10nProvider({ children, defaultLang = 'zh-CN' }) {
    const [lang, setLangState] = useState(() => {
        // 优先级 1: 尝试从 localStorage 获取
        const savedLang = normalizeLang(window.localStorage.getItem(LANG_STORAGE_KEY));
        if (savedLang) return savedLang;

        // 优先级 2: 尝试获取浏览器语言（含 zh-CN / zh_CN / en-US 等）
        if (typeof navigator !== 'undefined' && navigator.language) {
            const fromBrowser = normalizeLang(navigator.language);
            if (fromBrowser) return fromBrowser;
        }
        // 优先级 3: 兜底语言
        return normalizeLang(defaultLang) || 'zh-CN';
    });

    // 渲染期即同步全局请求语言，确保首帧发出的 fetch 就带上正确语言
    activeLang = lang;

    // 同步 <html lang>
    useEffect(() => {
        if (typeof document !== 'undefined') {
            document.documentElement.lang = lang;
        }
    }, [lang]);

    // 暴露给外部的切换语言方法
    const setLang = useCallback((newLang) => {
        const normalized = normalizeLang(newLang);
        if (normalized) {
            activeLang = normalized;
            setLangState(normalized);
            window.localStorage.setItem(LANG_STORAGE_KEY, normalized);
        } else {
            console.warn(`Language ${newLang} not found.`);
        }
    }, []);

    // 核心翻译函数
    const t = useCallback((key, args = {}) => {
        const dict = dictionaries[lang];
        // 如果找不到对应的翻译，降级显示 key 本身（英文源文本即 key）
        let text = (dict && dict[key]) || key;

        // 处理变量插值 (例如: {name})
        if (Object.keys(args).length > 0) {
            Object.entries(args).forEach(([argKey, argVal]) => {
                const regex = new RegExp(`\\{${argKey}\\}`, 'g');
                text = text.replace(regex, String(argVal));
            });
        }

        return text;
    }, [lang]);

    return (
        <L10nContext.Provider value={{ t, lang, setLang }}>
            {children}
        </L10nContext.Provider>
    );
}

// 4. 导出自定义 Hook，让组件使用
export function useL10n() {
    const context = useContext(L10nContext);
    if (!context) {
        throw new Error('useL10n must be used within a L10nProvider');
    }
    return context;
}

// 供非 React 模块（如 api.js）使用：按当前生效语言翻译，不依赖 Hook
export function translate(key, args = {}) {
    const dict = dictionaries[activeLang];
    let text = (dict && dict[key]) || key;
    if (Object.keys(args).length > 0) {
        Object.entries(args).forEach(([argKey, argVal]) => {
            const regex = new RegExp(`\\{${argKey}\\}`, 'g');
            text = text.replace(regex, String(argVal));
        });
    }
    return text;
}
