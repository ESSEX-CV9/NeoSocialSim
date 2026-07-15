import { useEffect, useState } from 'react';
import { Button, Checkbox, Segmented, useI18n } from '@socialsim/ui';
import type { PersonaBand, VariableCard, VariableKind, VariableOrigin, VariableValueSource } from '@socialsim/shared';
import { checkExpr, unwrapRate, wrapRate, type RateUnit, type RefEntry } from '../bridge/expr-utils.js';
import { BandEditor } from '../bridge/BandEditor.js';
import { Ruler } from './Ruler.js';
import { AccountPicker } from './AccountPicker.js';
import { cardRange } from './varcard-utils.js';

/**
 * 变量卡编辑器（一张卡一次填完）：定义区 + 适用范围区 + 每档话术区 + 保存/删除。
 * 「变量」面板（世界卡 / 出厂卡的世界级重写）与 NPC 设计器变量页（私有卡）共用。
 * 稳定键/类型/值来源创建后不可改（作为只读标签展示）；出厂卡 source≠runtime 时定义区只读，只放开话术；
 * 内置动态（decay.mode='builtin'）的自变区只读。保存把整张卡经 onSave 落盘（PUT /api/variables/:key 或角色文件）。
 */

const UNIT_KEY: Record<RateUnit, string> = {
  每模拟分钟: 'bridge.unit.min',
  每模拟小时: 'bridge.unit.hour',
  每模拟天: 'bridge.unit.day',
};

interface Draft {
  displayName: string;
  valuesText: string;
  enumBaseline: string;
  freeText: boolean;
  min: number;
  max: number;
  baseline: string;
  baselineRule: boolean;
  decayMode: 'linear' | 'ease' | 'none' | 'builtin';
  decayRate: number;
  builtinDynamic: string;
  formula: string;
  formulaUnit: RateUnit;
  ladder: [string, number][];
  anchors: [string, number][];
  llm: boolean;
  updateHint: string;
  appliesAll: boolean;
  appliesList: string[];
  bands: PersonaBand[];
}

function parseValues(text: string): string[] {
  return [...new Set(text.split(/[,，、]/).map((v) => v.trim()).filter(Boolean))];
}

function fromCard(card: VariableCard): Draft {
  const [min, max] = cardRange(card);
  const rawFormula = typeof card.formula === 'string' ? card.formula : '';
  const { expr, unit } = card.kind === 'derived' ? { expr: rawFormula, unit: '每模拟分钟' as RateUnit } : unwrapRate(rawFormula);
  const baseline = card.baseline;
  return {
    displayName: card.displayName ?? card.key ?? '',
    valuesText: (card.values ?? []).join('，'),
    enumBaseline: typeof baseline === 'string' ? baseline : '',
    freeText: card.freeText === true,
    min, max,
    baseline: typeof baseline === 'number' ? String(baseline) : typeof baseline === 'string' ? baseline : '',
    baselineRule: !!baseline && typeof baseline === 'object',
    decayMode: card.decay?.mode ?? 'none',
    decayRate: card.decay && (card.decay.mode === 'linear' || card.decay.mode === 'ease') ? card.decay.ratePerSimMin : 0,
    builtinDynamic: card.decay?.mode === 'builtin' ? card.decay.dynamic : '',
    formula: expr,
    formulaUnit: unit,
    ladder: Object.entries(card.amplitudeLadder ?? {}),
    anchors: Object.entries(card.stateAnchors ?? {}),
    llm: card.llmAdjustable === true,
    updateHint: card.updateHint ?? '',
    appliesAll: !Array.isArray(card.appliesTo),
    appliesList: Array.isArray(card.appliesTo) ? card.appliesTo : [],
    bands: card.bands ?? [],
  };
}

/** 组装落盘卡（保 key/kind/source 不变；空字段剥除，满足 exactOptionalPropertyTypes）。 */
function toCard(d: Draft, base: VariableCard, showAppliesTo: boolean): VariableCard {
  const out: VariableCard = { key: base.key ?? '', kind: base.kind, displayName: d.displayName.trim() || (base.key ?? '') };
  if (base.source) out.source = base.source;
  if (d.bands.length) out.bands = d.bands;

  if (base.kind === 'enum') {
    const values = parseValues(d.valuesText);
    out.values = values;
    out.baseline = d.enumBaseline.trim() || values[0] || '';
    if (d.freeText) out.freeText = true;
    out.llmAdjustable = d.llm;
    if (d.llm && d.updateHint.trim()) out.updateHint = d.updateHint.trim();
  } else {
    out.range = [d.min, d.max];
    if (base.kind === 'derived') {
      if (d.formula.trim()) out.formula = d.formula.trim();
      out.llmAdjustable = false;
    } else {
      // cumulative
      if (d.baselineRule && base.baseline && typeof base.baseline === 'object') out.baseline = base.baseline;
      else if (d.baseline.trim() !== '') {
        const n = Number(d.baseline);
        out.baseline = Number.isFinite(n) && String(n) === d.baseline.trim() ? n : d.baseline.trim();
      }
      out.decay = d.decayMode === 'builtin'
        ? { mode: 'builtin', dynamic: d.builtinDynamic }
        : d.decayMode === 'none'
          ? { mode: 'none' }
          : { mode: d.decayMode, ratePerSimMin: d.decayRate };
      const wrapped = wrapRate(d.formula, d.formulaUnit);
      if (wrapped) out.formula = wrapped;
      out.llmAdjustable = d.llm;
      if (d.llm) {
        const ladder = Object.fromEntries(d.ladder.filter(([k]) => k.trim()));
        const anchors = Object.fromEntries(d.anchors.filter(([k]) => k.trim()));
        if (Object.keys(ladder).length) out.amplitudeLadder = ladder;
        if (Object.keys(anchors).length) out.stateAnchors = anchors;
        if (d.updateHint.trim()) out.updateHint = d.updateHint.trim();
      }
    }
  }
  if (showAppliesTo && !d.appliesAll) out.appliesTo = d.appliesList;
  return out;
}

function ExprStatus({ text, known }: { text: string; known: RefEntry[] }) {
  const { t } = useI18n();
  if (!text.trim()) return <div className="text-[11px] text-(--text-dim)">{t('bridge.expr.help')}</div>;
  const r = checkExpr(text, known);
  return (
    <div className="text-[11px] space-x-2">
      {r.used.length > 0 && (
        <span style={{ color: 'var(--good)' }}>
          {t('bridge.expr.used', { list: r.used.map((x) => t('bridge.paramOption', { zh: x.zh, key: x.key })).join('、') })}
        </span>
      )}
      {r.unknown.map((x) => (
        <span key={x.u} style={{ color: 'var(--crit)' }}>
          {t('bridge.expr.unknownPre', { u: `{${x.u}}` })}{x.sug ? t('bridge.expr.unknownSug', { sug: `{${x.sug}}` }) : ''}{t('bridge.expr.unknownPost')}
        </span>
      ))}
      {r.bare.map((b) => <span key={b} style={{ color: 'var(--warn)' }}>{t('bridge.expr.bare', { b, braced: `{${b}}` })}</span>)}
      {r.used.length === 0 && r.unknown.length === 0 && r.bare.length === 0 && <span className="text-(--text-dim)">{t('bridge.expr.plainNumber')}</span>}
    </div>
  );
}

function InsertSelect({ known, onInsert }: { known: RefEntry[]; onInsert: (t: string) => void }) {
  const { t } = useI18n();
  return (
    <select className="ui-input" value="" onChange={(e) => { if (e.target.value) onInsert(`{${e.target.value}}`); }}>
      <option value="">{t('bridge.insertParam')}</option>
      {known.map((r) => <option key={r.key} value={r.zh}>{t('bridge.paramOption', { zh: r.zh, key: r.key })}</option>)}
    </select>
  );
}

export function VariableCardEditor({
  card, origin, source, knownRefs, showAppliesTo, deletable, onSave, onDelete,
}: {
  card: VariableCard;
  origin: VariableOrigin;
  source: VariableValueSource;
  knownRefs: RefEntry[];
  /** 世界层自建卡才显示适用范围区（出厂卡恒全体、私有卡在谁文件里就是谁的）。 */
  showAppliesTo: boolean;
  /** 可删（自建世界卡=删卡；出厂卡有世界覆盖=清除覆盖）。 */
  deletable: boolean;
  onSave: (next: VariableCard) => Promise<string | null>;
  onDelete?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [d, setD] = useState<Draft>(() => fromCard(card));
  const [bandIdx, setBandIdx] = useState(0);
  const [tryV, setTryV] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const key = card.key ?? '';
  useEffect(() => { setD(fromCard(card)); setBandIdx(0); setTryV(null); setMsg(null); }, [card]);

  const set = (p: Partial<Draft>): void => setD((prev) => ({ ...prev, ...p }));
  const kind: VariableKind = card.kind;
  const isEnum = kind === 'enum';
  const isDerived = kind === 'derived';
  // 值来源不是「随世界运行」的卡（性格/立场/关系）：定义去档案改，这里只放开话术。内置动态自变区只读。
  const lockDef = source !== 'runtime';
  const lockDecay = d.decayMode === 'builtin';
  const range = cardRange(card);

  function setBands(next: PersonaBand[]): void { set({ bands: next }); }

  function addBand(): void {
    if (isEnum) {
      const used = new Set(d.bands.map((b) => b.value));
      const nextV = parseValues(d.valuesText).find((v) => !used.has(v));
      if (!nextV) return;
      setBands([...d.bands, { value: nextV, behavior: '' }]);
      setBandIdx(d.bands.length);
      return;
    }
    const [lo, hi] = [d.min, d.max];
    if (!d.bands.length) { setBands([{ min: lo, max: hi, behavior: '' }]); setBandIdx(0); return; }
    let wi = 0, wspan = -1;
    d.bands.forEach((b, i) => { const span = (b.max ?? hi) - (b.min ?? lo); if (span > wspan) { wspan = span; wi = i; } });
    const w = d.bands[wi]!;
    const wLo = w.min ?? lo, wHi = w.max ?? hi;
    const mid = hi - lo <= 1 ? Math.round(((wLo + wHi) / 2) * 100) / 100 : Math.round((wLo + wHi) / 2);
    const next = [...d.bands];
    next[wi] = { ...w, max: mid };
    next.splice(wi + 1, 0, { min: mid, max: wHi, behavior: '' });
    setBands(next);
    setBandIdx(wi + 1);
  }
  function deleteBand(i: number): void { const next = d.bands.filter((_, j) => j !== i); setBands(next); setBandIdx(Math.max(0, i - 1)); }

  async function save(): Promise<void> {
    setBusy(true); setMsg(null);
    const err = await onSave(toCard(d, card, showAppliesTo));
    setMsg(err ?? t('variables.editor.saved'));
    setBusy(false);
  }
  async function del(): Promise<void> {
    if (!onDelete) return;
    setBusy(true);
    await onDelete();
    setBusy(false);
  }

  const tryValue = tryV ?? (d.min + d.max) / 2;
  const hitIdx = isEnum || isDerived ? -1 : d.bands.findIndex((b) => b.value === undefined && tryValue >= (b.min ?? range[0]) && tryValue <= (b.max ?? range[1]));
  const band = d.bands[bandIdx];
  const kindLabel = isEnum ? t('variables.kind.enum') : isDerived ? t('variables.kind.derived') : t('variables.kind.cumulative');

  const row = 'flex items-center gap-2 flex-wrap';
  const lab = 'w-24 shrink-0 text-[11px] text-(--text-dim)';

  return (
    <div className="flex flex-col gap-3 text-(--text)">
      {/* 头：显示名 + 键 + 类型/来源标签 */}
      <div className="flex items-baseline gap-2 flex-wrap">
        {lockDef ? <span className="text-base font-bold">{d.displayName || key}</span> : (
          <input className="ui-input w-40 font-semibold" value={d.displayName} onChange={(e) => set({ displayName: e.target.value })} />
        )}
        <span className="text-[11px] text-(--text-dim) font-mono" title={t('variables.keyLock')}>{key} 🔒</span>
        <span className="text-[10px] text-(--text-dim) border border-(--border) rounded px-1">{kindLabel}</span>
        <span className="text-[10px] text-(--text-dim) border border-(--border) rounded px-1">{t(`variables.source.${source}`)}</span>
        <span className="text-[10px] text-(--text-dim) border border-(--border) rounded px-1">{t(`variables.origin.${origin}`)}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>{t('variables.editor.save')}</Button>
          {deletable && onDelete && (
            <Button variant="danger" size="sm" icon="ri-delete-bin-line" disabled={busy} onClick={() => void del()}>
              {origin === 'global' ? t('variables.editor.clearOverride') : t('variables.editor.delete')}
            </Button>
          )}
        </div>
      </div>
      {msg && <div className="text-[11px] text-(--text-dim)">{msg}</div>}

      {/* 定义区 */}
      <div className="border border-(--border) rounded-[10px] bg-(--surface) px-3 py-2.5 space-y-2">
        <div className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.editor.defHeader')}</div>
        {lockDef && <div className="text-[11px] text-(--text-dim)">{t('variables.editor.defLocked')}</div>}
        <fieldset disabled={lockDef} className={lockDef ? 'opacity-60 space-y-2' : 'space-y-2'}>
          {isEnum ? (
            <>
              <div className={row}>
                <span className={lab}>{t('variables.def.enumValues')}</span>
                <input className="ui-input flex-1" placeholder={t('variables.def.enumValues.ph')} value={d.valuesText} onChange={(e) => set({ valuesText: e.target.value })} />
              </div>
              <div className={row}>
                <span className={lab}>{t('variables.def.enumBaseline')}</span>
                <select className="ui-input" value={d.enumBaseline} onChange={(e) => set({ enumBaseline: e.target.value })}>
                  <option value="">{t('variables.def.enumBaseline.first')}</option>
                  {parseValues(d.valuesText).map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <Checkbox checked={d.freeText} onChange={(freeText) => set({ freeText })}><span className="text-xs" title={t('variables.def.freeText.title')}>{t('variables.def.freeText')}</span></Checkbox>
              </div>
            </>
          ) : isDerived ? (
            <>
              <div className={row}>
                <span className={lab}>{t('variables.def.range')}</span>
                <input className="ui-input w-18" type="number" value={d.min} onChange={(e) => set({ min: Number(e.target.value) })} /> ~
                <input className="ui-input w-18" type="number" value={d.max} onChange={(e) => set({ max: Number(e.target.value) })} />
              </div>
              <div className={row}>
                <span className={lab}>{t('variables.def.computeFormula')}</span>
                <input className="ui-input flex-1 font-mono" placeholder={t('variables.def.formula.ph')} value={d.formula} onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(x) => set({ formula: d.formula + x })} />
              </div>
              <div className="ml-26"><ExprStatus text={d.formula} known={knownRefs} /></div>
              <div className="text-[11px] text-(--text-dim) ml-26">{t('variables.def.derivedNote')}</div>
            </>
          ) : (
            <>
              <div className={row}>
                <span className={lab}>{t('variables.def.range')}</span>
                <input className="ui-input w-18" type="number" value={d.min} onChange={(e) => set({ min: Number(e.target.value) })} /> ~
                <input className="ui-input w-18" type="number" value={d.max} onChange={(e) => set({ max: Number(e.target.value) })} />
              </div>
              <div className={row}>
                <span className={lab}>{t('variables.def.baseline')}</span>
                {d.baselineRule ? <span className="text-xs text-(--text-dim)">{t('variables.def.baselineRule')}</span> : (
                  <>
                    <input className="ui-input flex-1 font-mono" placeholder={t('variables.def.baseline.ph')} value={d.baseline} onChange={(e) => set({ baseline: e.target.value })} />
                    <InsertSelect known={knownRefs} onInsert={(x) => set({ baseline: d.baseline + x })} />
                  </>
                )}
              </div>
              {!d.baselineRule && <div className="ml-26"><ExprStatus text={d.baseline} known={knownRefs} /></div>}
              <div className={row}>
                <span className={lab}>{t('variables.def.decay')}</span>
                {lockDecay ? <span className="text-xs text-(--text-dim)">{t('variables.def.decay.builtin', { dyn: d.builtinDynamic })}</span> : (
                  <>
                    <select className="ui-input" value={d.decayMode} onChange={(e) => set({ decayMode: e.target.value as Draft['decayMode'] })}>
                      <option value="linear">{t('variables.def.decay.linear')}</option>
                      <option value="ease">{t('variables.def.decay.ease')}</option>
                      <option value="none">{t('variables.def.decay.none')}</option>
                    </select>
                    {d.decayMode !== 'none' && (
                      <>
                        <span className="text-[11px] text-(--text-dim)">{t('variables.def.rate')}</span>
                        <input className="ui-input w-20" type="number" step="0.01" value={d.decayRate} onChange={(e) => set({ decayRate: Number(e.target.value) })} />
                        <span className="text-[11px] text-(--text-dim)">{t('bridge.def.perSimMin')}</span>
                      </>
                    )}
                  </>
                )}
              </div>
              <div className={row}>
                <span className={lab}>{t('variables.def.changeFormula')}</span>
                <select className="ui-input" value={d.formulaUnit} onChange={(e) => set({ formulaUnit: e.target.value as RateUnit })}>
                  {(['每模拟分钟', '每模拟小时', '每模拟天'] as RateUnit[]).map((u) => <option key={u} value={u}>{t(UNIT_KEY[u])}</option>)}
                </select>
                <input className="ui-input flex-1 font-mono" placeholder={t('variables.def.changeFormula.ph')} value={d.formula} onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(x) => set({ formula: d.formula + x })} />
              </div>
              <div className="ml-26"><ExprStatus text={d.formula} known={knownRefs} /></div>
            </>
          )}

          {/* AI 可调（派生型不可调，隐藏） */}
          {!isDerived && (
            <div className={row}>
              <span className={lab}>{t('variables.def.llmAdjustable')}</span>
              <Checkbox checked={d.llm} onChange={(llm) => set({ llm })}><span className="text-xs">{t('variables.def.llmAdjustable.desc')}</span></Checkbox>
            </div>
          )}
          {/* 更新规则：对一切 AI 可调卡开放（v2 起数值卡也有） */}
          {d.llm && (
            <div className={`${row} items-start`}>
              <span className={`${lab} pt-1`}>{t('variables.def.updateHint')}</span>
              <textarea className="ui-input flex-1 min-h-14" placeholder={t('variables.def.updateHint.ph')} value={d.updateHint} onChange={(e) => set({ updateHint: e.target.value })} />
            </div>
          )}
          {/* 调法：数值累积 + AI 可调才有幅度梯子/状态档 */}
          {d.llm && kind === 'cumulative' && (
            <>
              <div className={row}>
                <span className={lab}>{t('variables.def.ladder')}</span>
                {d.ladder.map(([k, v], i) => (
                  <span key={i} className="flex items-center gap-1">
                    <input className="ui-input w-14" value={k} onChange={(e) => set({ ladder: d.ladder.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                    <input className="ui-input w-16" type="number" value={v} onChange={(e) => set({ ladder: d.ladder.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                  </span>
                ))}
                <Button size="sm" onClick={() => set({ ladder: [...d.ladder, ['', 0]] })}>+</Button>
              </div>
              <div className={`${row} items-start`}>
                <span className={`${lab} pt-1`}>{t('variables.def.anchors')}</span>
                <div className="space-y-1">
                  {d.anchors.map(([k, v], i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <input className="ui-input w-28" placeholder={t('variables.def.anchor.ph')} value={k} onChange={(e) => set({ anchors: d.anchors.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                      <input className="ui-input w-20" type="number" value={v} onChange={(e) => set({ anchors: d.anchors.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                      <button className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs" onClick={() => set({ anchors: d.anchors.filter((_, j) => j !== i) })}>✕</button>
                    </div>
                  ))}
                  <Button size="sm" onClick={() => set({ anchors: [...d.anchors, ['', 0]] })}>{t('variables.def.addAnchor')}</Button>
                  <div className="text-[11px] text-(--text-dim)">{t('variables.def.anchors.note')}</div>
                </div>
              </div>
            </>
          )}
        </fieldset>
      </div>

      {/* 适用范围区（世界层自建卡） */}
      {showAppliesTo && (
        <div className="border border-(--border) rounded-[10px] bg-(--surface) px-3 py-2.5 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.scope.header')}</span>
            <Segmented
              value={d.appliesAll ? 'all' : 'list'}
              onChange={(v) => set({ appliesAll: v === 'all' })}
              options={[{ value: 'all', label: t('variables.scope.all') }, { value: 'list', label: t('variables.scope.list') }]}
            />
          </div>
          {!d.appliesAll && (
            <div className="flex flex-wrap items-center gap-1.5">
              {d.appliesList.map((h) => (
                <span key={h} className="flex items-center gap-1 px-2 py-0.5 rounded-lg border border-(--accent) text-(--accent) text-xs">
                  @{h}
                  <button className="hover:text-(--crit) cursor-pointer" onClick={() => set({ appliesList: d.appliesList.filter((x) => x !== h) })}>✕</button>
                </span>
              ))}
              <button className="px-2 py-0.5 rounded-lg border border-dashed border-(--accent) text-(--accent) text-xs cursor-pointer" onClick={() => setPickOpen(true)}>{t('variables.scope.add')}</button>
              {!d.appliesList.length && <span className="text-[11px] text-(--text-dim)">{t('variables.scope.empty')}</span>}
            </div>
          )}
          <div className="text-[11px] text-(--text-dim)">{t('variables.scope.hint')}</div>
        </div>
      )}

      {/* 每档话术区 */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-(--text-dim) tracking-wide">{t('variables.bands.header')}</span>
          <span className="text-[11px] text-(--text-dim)">{isEnum ? t('variables.bands.enumHint', { n: parseValues(d.valuesText).length }) : t('variables.bands.rangeHint', { lo: range[0], hi: range[1] })}</span>
          {!isEnum && <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={addBand}>{t('variables.bands.add')}</Button>}
        </div>

        {/* 文本卡：值签片 */}
        {isEnum && (
          <div className="flex flex-wrap items-center gap-1.5">
            {parseValues(d.valuesText).map((v) => {
              const bi = d.bands.findIndex((b) => b.value === v);
              const on = bi >= 0 && bi === bandIdx;
              return (
                <button
                  key={v}
                  className={`px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors ${bi >= 0 ? 'border-(--accent)' : 'border-dashed border-(--border) text-(--text-dim) hover:text-(--accent) hover:border-(--accent)'}`}
                  style={on ? { background: 'var(--grad-accent)', color: 'var(--accent-ink)', borderColor: 'transparent' } : bi >= 0 ? { color: 'var(--accent)' } : undefined}
                  title={bi >= 0 ? t('variables.bands.enum.editTitle') : t('variables.bands.enum.addTitle')}
                  onClick={() => { if (bi >= 0) setBandIdx(bi); else { setBands([...d.bands, { value: v, behavior: '' }]); setBandIdx(d.bands.length); } }}
                >
                  {v}
                </button>
              );
            })}
            <span className="text-[11px] text-(--text-dim)">{t('variables.bands.enum.chipHint')}</span>
          </div>
        )}

        {/* 数值卡：标尺 + 试值 */}
        {!isEnum && (
          <>
            <Ruler bands={d.bands} range={range} selIdx={bandIdx} hitIdx={tryV === null ? -1 : hitIdx} readOnly={false} onSelect={setBandIdx} onChange={setBands} />
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-(--text-dim) shrink-0">{t('bridge.tryValue')}</span>
              <input type="range" className="flex-1 accent-(--good)" min={range[0]} max={range[1]} step={range[1] - range[0] <= 1 ? 0.01 : 1} value={tryValue} onChange={(e) => setTryV(Number(e.target.value))} />
              <span className="w-12 text-right tabular-nums text-xs" style={{ color: 'var(--good)' }}>{range[1] - range[0] <= 1 ? tryValue.toFixed(2) : Math.round(tryValue)}</span>
              <span className="text-[11px] text-(--text-dim)">{t('bridge.tryHint')}</span>
            </div>
          </>
        )}

        {/* 档编辑 */}
        {d.bands.length === 0 ? (
          <div className="text-center py-8 text-(--text-dim)">
            <div className="mb-2">{isEnum ? t('variables.bands.empty.enum') : t('variables.bands.empty.numeric')}</div>
            {!isEnum && <Button variant="primary" size="sm" onClick={addBand}>{t('bridge.cutFirst')}</Button>}
          </div>
        ) : band ? (
          <BandEditor band={band} readOnly={false} onChange={(b) => setBands(d.bands.map((x, i) => (i === bandIdx ? b : x)))} onDelete={() => deleteBand(bandIdx)} />
        ) : (
          <div className="text-(--text-dim) text-xs">{t('bridge.pickBand')}</div>
        )}
      </div>

      {pickOpen && (
        <AccountPicker
          exclude={d.appliesList}
          onPick={(h) => { set({ appliesList: [...d.appliesList, h] }); setPickOpen(false); }}
          onClose={() => setPickOpen(false)}
        />
      )}
    </div>
  );
}
