import { useEffect, useRef, useState } from 'react';
import { useTheme, useGlassFrost, PALETTES, GLASS_RANGE } from './theme.js';

/**
 * 顶栏主题控件（编辑器与 studio 共用）：配色下拉 + 玻璃虚实拉杆。
 * 明暗（日月钮）由各 app 自己画（保留独立）；这里只管配色与磨砂半径。
 * 样式走 theme.css 令牌，两端都 import 了 theme.css 故可直接用。
 */

/** 配色下拉：当前主色圆点 + 主题名，点开列全部主题（方便以后追加）。 */
export function PaletteDropdown({ title }: { title?: string | undefined }) {
  const { palette, setPalette } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cur = PALETTES.find((p) => p.id === palette) ?? PALETTES[0]!;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        title={title}
        className="flex items-center gap-1.5 h-7 px-2 rounded-[9px] border border-(--border) text-xs text-(--text) hover:border-(--border-2) cursor-pointer"
      >
        <span className="w-3 h-3 rounded-full shrink-0" style={{ background: cur.swatch }} />
        <span>{cur.label}</span>
        <i className="ri-arrow-down-s-line text-(--text-dim)" />
      </button>
      {open && (
        <div className="absolute top-full right-0 mt-1 z-50 min-w-[132px] rounded-[10px] border border-(--border) bg-(--surface) glass-blur shadow-md overflow-hidden">
          {PALETTES.map((p) => (
            <button
              key={p.id}
              onClick={() => { setPalette(p.id); setOpen(false); }}
              className={`flex items-center gap-2 w-full px-2.5 py-1.5 text-xs text-left cursor-pointer hover:bg-(--card) ${p.id === palette ? 'bg-(--card)' : ''}`}
            >
              <span className="w-3 h-3 rounded-full shrink-0" style={{ background: p.swatch }} />
              <span className="flex-1 text-(--text)">{p.label}</span>
              {p.id === palette && <i className="ri-check-line text-(--accent)" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 面板虚实拉杆：调 --glass-alpha（面板表面不透明度），越低面板越通透（磨砂半径固定）。 */
export function GlassSlider({ title }: { title?: string | undefined }) {
  const { frost, setFrost } = useGlassFrost();
  return (
    <label title={title} className="flex items-center gap-1.5 h-7 px-2 rounded-[9px] border border-(--border) cursor-pointer">
      <i className="ri-contrast-drop-line text-(--text-dim) text-sm" />
      <input
        type="range"
        min={GLASS_RANGE.min}
        max={GLASS_RANGE.max}
        step={GLASS_RANGE.step}
        value={frost}
        onChange={(e) => setFrost(Number(e.target.value))}
        style={{ accentColor: 'var(--accent)' }}
        className="w-16"
      />
    </label>
  );
}
