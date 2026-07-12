import { useCallback, useEffect, useState } from 'react';

/**
 * 主题控制（编辑器与 studio 共用）。在 <html> 上打 data-palette / data-mode，
 * 令牌系统（theme.css）据此切换。mode 支持 'auto'（跟随 OS），解析后写入 data-mode
 * 的始终是具体的 'light' / 'dark'，以命中 theme.css 的复合选择器。
 */

export type Palette = 'slate' | 'cyan' | 'azure' | 'pastel';
export type ThemeMode = 'light' | 'dark' | 'auto';
export type ResolvedMode = 'light' | 'dark';

export interface PaletteInfo {
  id: Palette;
  /** 展示名（英文，双语在各 app 的 i18n 里另配） */
  label: string;
  /** 主强调色，供切换器画色点 */
  swatch: string;
}

export const PALETTES: PaletteInfo[] = [
  { id: 'slate', label: 'Slate', swatch: '#ef8354' },
  { id: 'cyan', label: 'Cyan', swatch: '#30bced' },
  { id: 'azure', label: 'Azure', swatch: '#507dbc' },
  { id: 'pastel', label: 'Pastel', swatch: '#79addc' },
];

const PALETTE_KEY = 'socialsim.theme.palette';
const MODE_KEY = 'socialsim.theme.mode';
const DEFAULT_PALETTE: Palette = 'slate';
const DEFAULT_MODE: ThemeMode = 'dark';

function prefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

export function resolveMode(mode: ThemeMode): ResolvedMode {
  return mode === 'auto' ? (prefersDark() ? 'dark' : 'light') : mode;
}

/** 直接把主题写到 document（供非 React 场合 / 首帧防闪）。 */
export function applyTheme(palette: Palette, mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-mode', resolveMode(mode));
}

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  const v = localStorage.getItem(key);
  return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export interface ThemeController {
  palette: Palette;
  mode: ThemeMode;
  resolvedMode: ResolvedMode;
  setPalette: (p: Palette) => void;
  setMode: (m: ThemeMode) => void;
}

/**
 * 主题 hook：读/存 localStorage，把 palette/mode 反映到 <html>，'auto' 时随 OS 变化。
 * 在应用根组件调用一次即可（它只驱动全局 document 属性，无需 Provider）。
 */
export function useTheme(): ThemeController {
  const [palette, setPaletteState] = useState<Palette>(() =>
    readStored(PALETTE_KEY, ['slate', 'cyan', 'azure', 'pastel'], DEFAULT_PALETTE),
  );
  const [mode, setModeState] = useState<ThemeMode>(() =>
    readStored(MODE_KEY, ['light', 'dark', 'auto'], DEFAULT_MODE),
  );

  useEffect(() => {
    applyTheme(palette, mode);
  }, [palette, mode]);

  // 'auto' 下跟随系统明暗变化实时刷新
  useEffect(() => {
    if (mode !== 'auto' || typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme(palette, mode);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [mode, palette]);

  const setPalette = useCallback((p: Palette) => {
    localStorage.setItem(PALETTE_KEY, p);
    setPaletteState(p);
  }, []);
  const setMode = useCallback((m: ThemeMode) => {
    localStorage.setItem(MODE_KEY, m);
    setModeState(m);
  }, []);

  return { palette, mode, resolvedMode: resolveMode(mode), setPalette, setMode };
}

/* ---- 面板玻璃虚实（--glass-alpha：面板表面不透明度百分比，越低越通透/虚；磨砂半径固定）。
   用户在顶栏拉杆调。控制的是"面板有多实"（看得穿多少画布），比调模糊半径直观得多。 ---- */
const GLASS_KEY = 'socialsim.theme.glassAlpha';
const DEFAULT_GLASS = 82; // 百分比：面板表面保留多少不透明度（100=最实，越低越虚）
const GLASS_MIN = 40;
const GLASS_MAX = 100;

/** 把面板不透明度写到 <html> 的 --glass-alpha（0..1；供非 React 场合 / 首帧防闪）。 */
export function applyGlass(pct: number): void {
  if (typeof document === 'undefined') return;
  document.documentElement.style.setProperty('--glass-alpha', String(pct / 100));
}

/** 面板玻璃虚实 hook：读/存 localStorage（百分比），反映到 <html> 的 --glass-alpha。应用根调一次即可。 */
export function useGlassFrost(): { frost: number; setFrost: (n: number) => void } {
  const [frost, setFrostState] = useState<number>(() => {
    if (typeof localStorage === 'undefined') return DEFAULT_GLASS;
    const raw = localStorage.getItem(GLASS_KEY);
    const v = raw == null ? DEFAULT_GLASS : Number(raw);
    return Number.isFinite(v) ? Math.min(GLASS_MAX, Math.max(GLASS_MIN, v)) : DEFAULT_GLASS;
  });
  useEffect(() => {
    applyGlass(frost);
  }, [frost]);
  const setFrost = useCallback((n: number) => {
    const v = Math.min(GLASS_MAX, Math.max(GLASS_MIN, n));
    localStorage.setItem(GLASS_KEY, String(v));
    setFrostState(v);
  }, []);
  return { frost, setFrost };
}

export const GLASS_RANGE = { min: GLASS_MIN, max: GLASS_MAX, step: 5 } as const;
