import { useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PersonaBand, VariableCard, VariableCardOverride } from '@socialsim/shared';
import { BandEditor } from '../bridge/BandEditor.js';
import { Ruler } from './Ruler.js';

/**
 * 角色级定制编辑器（对内置/世界变量的单角色重写，产 VariableCardOverride）。
 * 「变量」面板的「按角色定制」区与 NPC 设计器变量页共用。
 * 只落与基定义不同的字段；文本变量的提示词按值合并（只列本角色改写/新增的值），数值变量整组替换。
 */

const deepEq = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

interface OvDraft {
  values: string[];
  baseline: string;
  updateHint: string;
  bands: PersonaBand[];
}

export function OverrideEditor({ base, override, hasOverride, onSave, onClear }: {
  base: VariableCard;
  override: VariableCardOverride;
  hasOverride: boolean;
  onSave: (ov: VariableCardOverride) => Promise<string | null>;
  onClear: () => Promise<void>;
}) {
  const { t } = useI18n();
  const isEnum = base.kind === 'enum';
  const baseValues = base.values ?? [];
  const baseBands = base.bands ?? [];
  const [d, setD] = useState<OvDraft>(() => ({
    values: override.values ?? baseValues,
    baseline: override.baseline !== undefined ? String(override.baseline) : typeof base.baseline === 'string' || typeof base.baseline === 'number' ? String(base.baseline) : '',
    updateHint: override.updateHint ?? base.updateHint ?? '',
    // 数值变量：以基定义分档为草稿整组编辑；文本变量：只列本角色重写的值（按值合并）。
    bands: override.bands ?? (isEnum ? [] : baseBands),
  }));
  const [bandIdx, setBandIdx] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<OvDraft>): void => setD((prev) => ({ ...prev, ...p }));
  const range: [number, number] = Array.isArray(base.range) ? [base.range[0] ?? 0, base.range[1] ?? 100] : [0, 100];
  const values = isEnum ? [...new Set(d.values.map((v) => v.trim()).filter(Boolean))] : [];

  function build(): VariableCardOverride {
    const ov: VariableCardOverride = {};
    if (isEnum && !deepEq(values, baseValues)) ov.values = values;
    const baseBaselineStr = typeof base.baseline === 'string' || typeof base.baseline === 'number' ? String(base.baseline) : '';
    if (d.baseline.trim() !== baseBaselineStr) {
      const n = Number(d.baseline);
      if (d.baseline.trim() !== '') ov.baseline = isEnum ? d.baseline.trim() : Number.isFinite(n) && String(n) === d.baseline.trim() ? n : d.baseline.trim();
    }
    if (base.llmAdjustable && d.updateHint.trim() !== (base.updateHint ?? '').trim() && d.updateHint.trim()) ov.updateHint = d.updateHint.trim();
    if (isEnum) { if (d.bands.length) ov.bands = d.bands; }
    else if (!deepEq(d.bands, baseBands)) ov.bands = d.bands;
    return ov;
  }

  async function save(): Promise<void> { setBusy(true); setMsg(null); const err = await onSave(build()); setMsg(err ?? t('npc.vars.override.saved')); setBusy(false); }

  function addBand(): void {
    if (isEnum) return;
    const [lo, hi] = range;
    if (!d.bands.length) { set({ bands: [{ min: lo, max: hi, behavior: '' }] }); setBandIdx(0); return; }
    let wi = 0, wspan = -1;
    d.bands.forEach((b, i) => { const span = (b.max ?? hi) - (b.min ?? lo); if (span > wspan) { wspan = span; wi = i; } });
    const w = d.bands[wi]!;
    const mid = hi - lo <= 1 ? Math.round((((w.min ?? lo) + (w.max ?? hi)) / 2) * 100) / 100 : Math.round(((w.min ?? lo) + (w.max ?? hi)) / 2);
    const next = [...d.bands];
    next[wi] = { ...w, max: mid };
    next.splice(wi + 1, 0, { min: mid, max: w.max ?? hi, behavior: '' });
    set({ bands: next }); setBandIdx(wi + 1);
  }

  const band = d.bands[bandIdx];
  const row = 'flex items-center gap-2 flex-wrap';
  const lab = 'w-24 shrink-0 text-[11px] text-(--text-dim)';

  return (
    <div className="flex flex-col gap-3 text-(--text)">
      <div className="flex items-baseline gap-2 flex-wrap">
        <span className="text-base font-bold">{base.displayName ?? base.key}</span>
        <span className="text-[11px] text-(--text-dim) font-mono">{base.key}</span>
        <span className="text-[11px] text-(--text-dim)">{t('npc.vars.override.title')}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>{t('npc.vars.override.save')}</Button>
          {hasOverride && <Button size="sm" disabled={busy} onClick={() => void onClear()}>{t('npc.vars.override.clear')}</Button>}
        </div>
      </div>
      <div className="text-[11px] text-(--text-dim)">{t('npc.vars.override.hint')}</div>
      {msg && <div className="text-[11px] text-(--text-dim)">{msg}</div>}

      <div className="border border-(--border) rounded-[10px] bg-(--surface) px-3 py-2.5 space-y-2">
        {isEnum && (
          <div className={`${row} items-start`}>
            <span className={`${lab} pt-1`}>{t('variables.def.enumValues')}</span>
            <div className="space-y-1">
              {d.values.map((v, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <input className="ui-input w-48" placeholder={t('variables.def.value.ph')} value={v}
                    onChange={(e) => set({ values: d.values.map((x, j) => (j === i ? e.target.value : x)) })} />
                  <button className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs" onClick={() => set({ values: d.values.filter((_, j) => j !== i) })}>✕</button>
                </div>
              ))}
              <Button size="sm" onClick={() => set({ values: [...d.values, ''] })}>{t('variables.def.values.add')}</Button>
            </div>
          </div>
        )}
        <div className={row}>
          <span className={lab}>{isEnum ? t('variables.def.enumBaseline') : t('variables.def.baseline')}</span>
          {isEnum ? (
            <select className="ui-input" value={d.baseline} onChange={(e) => set({ baseline: e.target.value })}>
              <option value="">{t('variables.def.enumBaseline.first')}</option>
              {values.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          ) : (
            <input className="ui-input flex-1 font-mono" value={d.baseline} onChange={(e) => set({ baseline: e.target.value })} />
          )}
        </div>
        {base.llmAdjustable && (
          <div className={`${row} items-start`}>
            <span className={`${lab} pt-1`}>{t('variables.def.updateHint')}</span>
            <textarea className="ui-input flex-1 min-h-12" placeholder={t('variables.def.updateHint.ph')} value={d.updateHint} onChange={(e) => set({ updateHint: e.target.value })} />
          </div>
        )}
      </div>

      {/* 提示词（数值=分档；文本=按值） */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-(--text-dim) tracking-wide">{isEnum ? t('variables.bands.header.enum') : t('variables.bands.header.numeric')}</span>
          {!isEnum && <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={addBand}>{t('variables.bands.add')}</Button>}
        </div>
        {isEnum && (
          <div className="flex flex-wrap items-center gap-1.5">
            {values.map((v) => {
              const bi = d.bands.findIndex((b) => b.value === v);
              const inBase = baseBands.some((b) => b.value === v);
              const on = bi >= 0 && bi === bandIdx;
              return (
                <button
                  key={v}
                  className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${bi >= 0 ? 'border-(--accent)' : 'border-dashed border-(--border) text-(--text-dim) hover:text-(--accent) hover:border-(--accent)'}`}
                  style={on ? { background: 'var(--grad-accent)', color: 'var(--accent-ink)', borderColor: 'transparent' } : bi >= 0 ? { color: 'var(--accent)' } : undefined}
                  title={inBase ? t('npc.vars.override.enumInBase') : t('npc.vars.override.enumNew')}
                  onClick={() => { if (bi >= 0) setBandIdx(bi); else { set({ bands: [...d.bands, { value: v, behavior: '' }] }); setBandIdx(d.bands.length); } }}
                >
                  {v}{inBase && bi < 0 ? ' ·' : ''}
                </button>
              );
            })}
            <span className="text-[11px] text-(--text-dim)">{t('npc.vars.override.enumChipHint')}</span>
          </div>
        )}
        {!isEnum && d.bands.length > 0 && (
          <Ruler bands={d.bands} range={range} selIdx={bandIdx} hitIdx={-1} readOnly={false} onSelect={setBandIdx} onChange={(b) => set({ bands: b })} />
        )}
        {d.bands.length === 0 ? (
          <div className="text-(--text-dim) text-[11px] py-2">{isEnum ? t('npc.vars.override.enumEmpty') : t('variables.bands.empty.numeric')}</div>
        ) : band ? (
          <BandEditor band={band} readOnly={false}
            onChange={(b) => set({ bands: d.bands.map((x, i) => (i === bandIdx ? b : x)) })}
            onDelete={() => { const next = d.bands.filter((_, j) => j !== bandIdx); set({ bands: next }); setBandIdx(Math.max(0, bandIdx - 1)); }} />
        ) : (
          <div className="text-(--text-dim) text-xs">{t('bridge.pickBand')}</div>
        )}
      </div>
    </div>
  );
}
