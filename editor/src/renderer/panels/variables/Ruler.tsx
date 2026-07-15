import { useRef } from 'react';
import { useI18n } from '@socialsim/ui';
import type { PersonaBand } from '@socialsim/shared';

/**
 * 横标尺：一档一块（按数值定位），选中档两端有可拖拽的边界把手（从旧下行桥面板抽出，供「变量」面板复用）。
 * 只服务数值卡的区间分档；文本卡用值签片，不用它。
 */
export function Ruler({
  bands, range, selIdx, hitIdx, readOnly, onSelect, onChange,
}: {
  bands: PersonaBand[];
  range: [number, number];
  selIdx: number;
  hitIdx: number;
  readOnly: boolean;
  onSelect: (i: number) => void;
  onChange: (b: PersonaBand[]) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [lo, hi] = range;
  const pct = (v: number): number => ((v - lo) / (hi - lo)) * 100;
  const fmt = (v: number): string => (hi - lo <= 1 ? v.toFixed(2) : String(Math.round(v)));

  function dragEdge(i: number, edge: 'min' | 'max', ev: React.MouseEvent): void {
    if (readOnly) return;
    ev.preventDefault();
    ev.stopPropagation();
    const rect = ref.current!.getBoundingClientRect();
    const eps = hi - lo <= 1 ? 0.02 : 1;
    // 起拖时锁定"贴在同一分界上的邻档"：相连的两档分界一起移动（拖开各自独立后不再回粘）。
    const start = bands[i]!;
    const startEdge = edge === 'min' ? (start.min ?? lo) : (start.max ?? hi);
    const buddy = bands.findIndex((x, j) =>
      j !== i && (edge === 'min' ? (x.max ?? hi) === startEdge : (x.min ?? lo) === startEdge),
    );
    const move = (e: MouseEvent): void => {
      let v = lo + ((e.clientX - rect.left) / rect.width) * (hi - lo);
      v = Math.max(lo, Math.min(hi, v));
      v = hi - lo <= 1 ? Math.round(v * 100) / 100 : Math.round(v);
      const b = bands[i]!;
      const bLo = b.min ?? lo;
      const bHi = b.max ?? hi;
      const nb = buddy >= 0 ? bands[buddy]! : null;
      const next = [...bands];
      if (edge === 'min') {
        const floor = nb ? (nb.min ?? lo) + eps : lo;
        v = Math.max(floor, Math.min(v, bHi - eps));
        next[i] = { ...b, min: v };
        if (nb) next[buddy] = { ...nb, max: v };
      } else {
        const ceil = nb ? (nb.max ?? hi) - eps : hi;
        v = Math.min(ceil, Math.max(v, bLo + eps));
        next[i] = { ...b, max: v };
        if (nb) next[buddy] = { ...nb, min: v };
      }
      onChange(next);
    };
    const up = (): void => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  const selBand = bands[selIdx];

  return (
    <div>
      <div ref={ref} className="relative select-none" style={{ height: 56 }}>
        <div className="absolute rounded-lg" style={{ left: 0, right: 0, top: 8, height: 40, background: 'var(--surface)' }} />
        {bands.map((b, i) => {
          const bLo = b.min ?? lo;
          const bHi = b.max ?? hi;
          const on = i === selIdx;
          return (
            <div
              key={i}
              className="absolute cursor-pointer overflow-hidden flex flex-col justify-center"
              style={{
                left: `${pct(bLo)}%`,
                width: `${Math.max(0, pct(bHi) - pct(bLo))}%`,
                top: 8,
                height: 40,
                padding: '0 8px',
                borderRadius: 8,
                border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`,
                background: on ? 'color-mix(in oklab, var(--accent) 14%, transparent)' : 'var(--card)',
                boxShadow: i === hitIdx ? 'inset 0 0 0 2px var(--good)' : undefined,
              }}
              onClick={() => onSelect(i)}
            >
              <div className="text-xs font-semibold truncate">{b.name?.trim() || t('bridge.unnamedBand')}</div>
              <div className="text-[10px] text-(--text-faint) tabular-nums truncate">{fmt(bLo)} ~ {fmt(bHi)}</div>
            </div>
          );
        })}
        {selBand && !readOnly && (['min', 'max'] as const).map((edge) => {
          const v = edge === 'min' ? (selBand.min ?? lo) : (selBand.max ?? hi);
          return (
            <div
              key={edge}
              className="absolute z-10 group flex justify-center cursor-ew-resize"
              style={{ left: `calc(${pct(v)}% - 5.5px)`, top: 2, height: 52, width: 11 }}
              onMouseDown={(e) => dragEdge(selIdx, edge, e)}
              title={t('bridge.dragBoundary')}
            >
              <span className="w-0.75 rounded bg-(--text-dim) group-hover:bg-(--accent)" />
            </div>
          );
        })}
      </div>
      <div className="relative h-4 text-[10px] text-(--text-faint) tabular-nums">
        {[0, 1, 2, 3, 4].map((k) => (
          <span key={k} className="absolute -translate-x-1/2" style={{ left: `${k * 25}%` }}>
            {fmt(lo + ((hi - lo) * k) / 4)}
          </span>
        ))}
      </div>
    </div>
  );
}
