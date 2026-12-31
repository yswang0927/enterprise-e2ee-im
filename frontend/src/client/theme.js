/**
 * 界面主题：浅色 / 暗色 / 跟随系统。
 *
 * - 三态偏好持久化在 localStorage（key: e2ee_im_theme）；
 * - resolved 主题 = 偏好为 system 时按 prefers-color-scheme 解析，否则取偏好本身；
 * - 通过在 <html> 上切换 Blueprint 的 bp6-dark class 生效：
 *   Blueprint 组件自动适配，同时 styles.css 中 html.bp6-dark 下的 --wc-* 语义变量随之切换；
 * - 模块加载时同步应用（首帧前生效，避免闪烁），index.html 中的内联脚本做更早的防闪兜底。
 */

const THEME_STORAGE_KEY = 'e2ee_im_theme';
const THEME_VALUES = ['light', 'dark', 'system'];

const darkQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;

let currentTheme = THEME_VALUES[2]; // 'system'
const listeners = new Set();

function readStoredTheme() {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_VALUES.includes(raw) ? raw : null;
  } catch (_) {
    return null;
  }
}

export function getTheme() {
  return currentTheme;
}

/** 解析后的实际主题（'light' | 'dark'），system 偏好已按系统深浅色展开 */
export function getResolvedTheme() {
  if (currentTheme === 'system') {
    return darkQuery?.matches ? 'dark' : 'light';
  }
  return currentTheme;
}

function persist(theme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (_) { }
}

function notify() {
  for (const cb of listeners) {
    try {
      cb(getTheme(), getResolvedTheme());
    } catch (_) { }
  }
}

function applyToDocument() {
  if (typeof document === 'undefined') return;
  const dark = getResolvedTheme() === 'dark';
  document.documentElement.classList.toggle('bp6-dark', dark);
  // 同步浏览器 UI 颜色（PWA 标题栏 / 移动端状态栏）
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', dark ? '#0c0f15' : '#c88662');
  }
}

export function setTheme(theme) {
  if (!THEME_VALUES.includes(theme)) return;
  currentTheme = theme;
  persist(theme);
  applyToDocument();
  notify();
}

export function subscribeTheme(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function init() {
  currentTheme = readStoredTheme() || THEME_VALUES[2];
  applyToDocument();
  // 跟随系统：系统深浅色变化时实时联动
  darkQuery?.addEventListener?.('change', () => {
    if (currentTheme !== 'system') return;
    applyToDocument();
    notify();
  });
}

init();
