import { useEffect, useState } from 'react';
import { Button, Checkbox, useI18n } from '@socialsim/ui';
import { api } from '../npc/ui.js';
import { checkExpr, unwrapRate, wrapRate, type RateUnit, type RefEntry } from './expr-utils.js';

/**
 * 运作设置卡（平铺可折叠）：编辑一个心情/自定义参数的运作方式（§2.2 参数定义那张表）。
 * 只对注册表参数（mood 组）出现；改动存为**世界级条目**（自定义参数本体 / 对内置的覆盖），
 * 经 PUT /api/params/:key 落盘（服务端复检三道闸）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；参数读写逻辑复用。
 */

type RawEntry = Record<string, unknown>;

interface DefState {
  displayName: string;
  min: number;
  max: number;
  kind: 'cumulative' | 'derived' | 'enum';
  /** 枚举型：候选值（逗号分隔文本形态编辑）。 */
  values: string;
  /** 枚举型：初始值。 */
  enumBaseline: string;
  /** 枚举型：允许回写自由填新文本。 */
  freeText: boolean;
  /** 枚举型：作者更新规则（逐字进回写 agent 的参数行）。 */
  updateHint: string;
  /** 起始值/基线：数字或算式字符串；线性规则对象暂不面板编辑（rule 非空时只读展示）。 */
  baseline: string;
  baselineRule: boolean;
  decayMode: 'linear' | 'ease' | 'none' | 'builtin';
  decayRate: number;
  builtinDynamic: string;
  formula: string;
  formulaUnit: RateUnit;
  llm: boolean;
  ladder: [string, number][];
  anchors: [string, number][];
}

/** 变化公式单位是数据（RateUnit），只本地化显示标签。 */
const UNIT_KEY: Record<RateUnit, string> = {
  每模拟分钟: 'bridge.unit.min',
  每模拟小时: 'bridge.unit.hour',
  每模拟天: 'bridge.unit.day',
};

function toState(key: string, merged: RawEntry): DefState {
  const range = Array.isArray(merged.range) ? (merged.range as number[]) : [0, 100];
  const decay = (merged.decay ?? {}) as { mode?: string; ratePerSimMin?: number; dynamic?: string };
  const rawFormula = typeof merged.formula === 'string' ? merged.formula : '';
  const { expr, unit } = unwrapRate(rawFormula);
  const baseline = merged.baseline;
  const enumValues = Array.isArray(merged.values)
    ? (merged.values as unknown[]).filter((v): v is string => typeof v === 'string')
    : [];
  return {
    displayName: typeof merged.displayName === 'string' ? merged.displayName : key,
    min: range[0] ?? 0,
    max: range[1] ?? 100,
    kind: merged.kind === 'derived' ? 'derived' : merged.kind === 'enum' ? 'enum' : 'cumulative',
    values: enumValues.join('，'),
    enumBaseline: merged.kind === 'enum' && typeof baseline === 'string' ? baseline : '',
    freeText: merged.freeText === true,
    updateHint: typeof merged.updateHint === 'string' ? merged.updateHint : '',
    baseline: typeof baseline === 'number' ? String(baseline) : typeof baseline === 'string' ? baseline : '',
    baselineRule: !!baseline && typeof baseline === 'object',
    decayMode: decay.mode === 'linear' || decay.mode === 'ease' || decay.mode === 'builtin' ? decay.mode : 'none',
    decayRate: decay.ratePerSimMin ?? 0,
    builtinDynamic: decay.dynamic ?? '',
    formula: expr,
    formulaUnit: unit,
    llm: merged.llmAdjustable === true,
    ladder: Object.entries((merged['幅度梯子'] as Record<string, number>) ?? {}),
    anchors: Object.entries((merged['状态档'] as Record<string, number>) ?? {}),
  };
}

function parseEnumValues(text: string): string[] {
  return [...new Set(text.split(/[,，、]/).map((v) => v.trim()).filter(Boolean))];
}

function toEntry(s: DefState, existing: RawEntry): RawEntry {
  // 枚举型：整条重建（不带数值专属字段，服务端会拒它们）。
  if (s.kind === 'enum') {
    const values = parseEnumValues(s.values);
    return {
      displayName: s.displayName.trim(),
      kind: 'enum',
      values,
      baseline: s.enumBaseline.trim() || values[0] || '',
      ...(s.freeText ? { freeText: true } : {}),
      llmAdjustable: s.llm,
      ...(s.updateHint.trim() ? { updateHint: s.updateHint.trim() } : {}),
    };
  }
  const entry: RawEntry = { ...existing };
  delete entry.values;
  delete entry.freeText;
  delete entry.updateHint;
  entry.displayName = s.displayName.trim();
  entry.range = [s.min, s.max];
  entry.kind = s.kind;
  if (s.baselineRule) {
    // 线性规则对象保持原样（不在面板编辑）
  } else if (s.baseline.trim() === '') {
    delete entry.baseline;
  } else {
    const n = Number(s.baseline);
    entry.baseline = Number.isFinite(n) && String(n) === s.baseline.trim() ? n : s.baseline.trim();
  }
  entry.decay = s.decayMode === 'builtin'
    ? { mode: 'builtin', dynamic: s.builtinDynamic }
    : s.decayMode === 'none'
      ? { mode: 'none' }
      : { mode: s.decayMode, ratePerSimMin: s.decayRate };
  const wrapped = wrapRate(s.formula, s.formulaUnit);
  if (wrapped) entry.formula = wrapped;
  else delete entry.formula;
  entry.llmAdjustable = s.llm;
  if (s.llm) {
    entry['幅度梯子'] = Object.fromEntries(s.ladder.filter(([k]) => k.trim()));
    entry['状态档'] = Object.fromEntries(s.anchors.filter(([k]) => k.trim()));
  }
  return entry;
}

function ExprStatus({ text, known }: { text: string; known: RefEntry[] }) {
  const { t } = useI18n();
  if (!text.trim()) {
    return <div className="text-[11px] text-(--text-dim)">{t('bridge.expr.help')}</div>;
  }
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
          {t('bridge.expr.unknownPre', { u: `{${x.u}}` })}
          {x.sug ? t('bridge.expr.unknownSug', { sug: `{${x.sug}}` }) : ''}
          {t('bridge.expr.unknownPost')}
        </span>
      ))}
      {r.bare.map((b) => (
        <span key={b} style={{ color: 'var(--warn)' }}>{t('bridge.expr.bare', { b, braced: `{${b}}` })}</span>
      ))}
      {r.used.length === 0 && r.unknown.length === 0 && r.bare.length === 0 && <span className="text-(--text-dim)">{t('bridge.expr.plainNumber')}</span>}
    </div>
  );
}

function InsertSelect({ known, onInsert }: { known: RefEntry[]; onInsert: (t: string) => void }) {
  const { t } = useI18n();
  return (
    <select
      className="ui-input"
      value=""
      onChange={(e) => { if (e.target.value) onInsert(`{${e.target.value}}`); }}
    >
      <option value="">{t('bridge.insertParam')}</option>
      {known.map((r) => <option key={r.key} value={r.zh}>{t('bridge.paramOption', { zh: r.zh, key: r.key })}</option>)}
    </select>
  );
}

export function DefCard({
  paramKey,
  merged,
  isWorldEntry,
  isCustom,
  knownRefs,
  onSaved,
}: {
  paramKey: string;
  /** 全局与世界层合并后的原始条目（世界优先）。 */
  merged: RawEntry;
  /** 世界层是否已有此条目（有=在编辑世界级；无=保存即建覆盖）。 */
  isWorldEntry: boolean;
  isCustom: boolean;
  knownRefs: RefEntry[];
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<DefState>(() => toState(paramKey, merged));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setS(toState(paramKey, merged)); setMsg(null); }, [paramKey, merged]);

  const set = (p: Partial<DefState>): void => setS((prev) => ({ ...prev, ...p }));
  const derived = s.kind === 'derived';
  const isEnum = s.kind === 'enum';

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api(`/api/params/${encodeURIComponent(paramKey)}`, 'PUT', toEntry(s, merged));
      if (res.ok) { setMsg(t('bridge.def.savedWorld')); onSaved(); }
      else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(t('bridge.def.saveFail', { e: data.error ?? res.status }));
      }
    } catch (e) {
      setMsg(t('bridge.def.saveFail', { e: String(e) }));
    } finally {
      setBusy(false);
    }
  }
  async function removeWorld(): Promise<void> {
    setBusy(true);
    try {
      await api(`/api/params/${encodeURIComponent(paramKey)}`, 'DELETE');
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  const decayDigest = s.decayMode === 'builtin'
    ? t('bridge.digest.builtin', { dyn: s.builtinDynamic })
    : s.decayMode === 'none' ? t('bridge.digest.noSelfChange') : t('bridge.digest.fallBaseline');
  const digest = isEnum
    ? t('bridge.digest.enum', { n: parseEnumValues(s.values).length, llm: s.llm ? t('bridge.digest.llmOn', { n: 0 }) : t('bridge.digest.llmOff') })
    : derived
      ? t('bridge.digest.derived')
      : t('bridge.digest.cumulative', {
          decay: decayDigest,
          formula: s.formula ? t('bridge.digest.plusFormula') : '',
          llm: s.llm ? t('bridge.digest.llmOn', { n: s.anchors.length }) : t('bridge.digest.llmOff'),
        });

  const row = 'flex items-center gap-2 flex-wrap';
  const lab = 'w-24 shrink-0 text-[11px] text-(--text-dim)';

  return (
    <div className="border border-(--border) rounded-[10px] bg-(--surface) px-3 py-2.5 space-y-2">
      <div className="text-[11px] text-(--text-dim) flex items-center gap-2 cursor-pointer select-none" onClick={() => setOpen((v) => !v)}>
        <span>{open ? '▾' : '▸'}</span>
        <span className="tracking-wide">{t('bridge.def.header')}</span>
        {!open && <span className="opacity-80">{digest}</span>}
        <span className="ml-auto font-mono" title={t('bridge.def.idLock.title')}>{t('bridge.def.idLabel', { key: paramKey })}</span>
        {!isCustom && <span>{t('bridge.def.builtinNote')}</span>}
      </div>
      {open && (
        <div className="space-y-2">
          <div className={row}>
            <span className={lab}>{t('bridge.def.nameRange')}</span>
            <input className="ui-input w-32" value={s.displayName} onChange={(e) => set({ displayName: e.target.value })} />
            {!isEnum && (
              <>
                <input className="ui-input w-18" type="number" value={s.min} onChange={(e) => set({ min: Number(e.target.value) })} /> ~
                <input className="ui-input w-18" type="number" value={s.max} onChange={(e) => set({ max: Number(e.target.value) })} />
              </>
            )}
          </div>
          <div className={row}>
            <span className={lab}>{t('bridge.def.kind')}</span>
            <label className="text-xs flex items-center gap-1">
              <input type="radio" className="accent-(--accent)" checked={s.kind === 'cumulative'} onChange={() => set({ kind: 'cumulative' })} /> {t('bridge.def.kind.cumulative')}
            </label>
            <label className="text-xs flex items-center gap-1">
              <input type="radio" className="accent-(--accent)" checked={derived} onChange={() => set({ kind: 'derived' })} /> {t('bridge.def.kind.derived')}
            </label>
            <label className="text-xs flex items-center gap-1" title={t('bridge.def.kind.enumTitle')}>
              <input type="radio" className="accent-(--accent)" checked={isEnum} onChange={() => set({ kind: 'enum' })} /> {t('bridge.def.kind.enum')}
            </label>
          </div>

          {isEnum ? (
            <>
              <div className={row}>
                <span className={lab}>{t('bridge.def.enumValues')}</span>
                <input className="ui-input flex-1" placeholder={t('bridge.def.enumValues.ph')} value={s.values}
                  onChange={(e) => set({ values: e.target.value })} />
              </div>
              <div className={row}>
                <span className={lab}>{t('bridge.def.enumBaseline')}</span>
                <select className="ui-input" value={s.enumBaseline} onChange={(e) => set({ enumBaseline: e.target.value })}>
                  <option value="">{t('bridge.def.enumBaseline.first')}</option>
                  {parseEnumValues(s.values).map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
                <Checkbox checked={s.freeText} onChange={(freeText) => set({ freeText })}>
                  <span className="text-xs" title={t('bridge.def.freeText.title')}>{t('bridge.def.freeText')}</span>
                </Checkbox>
              </div>
              <div className={row}>
                <span className={lab}>{t('bridge.def.llmAdjustable')}</span>
                <Checkbox checked={s.llm} onChange={(llm) => set({ llm })}>
                  <span className="text-xs">{t('bridge.def.llmAdjustable.desc')}</span>
                </Checkbox>
              </div>
              <div className={`${row} items-start`}>
                <span className={`${lab} pt-1`}>{t('bridge.def.updateHint')}</span>
                <textarea className="ui-input flex-1 min-h-14" placeholder={t('bridge.def.updateHint.ph')} value={s.updateHint}
                  onChange={(e) => set({ updateHint: e.target.value })} />
              </div>
              <div className="text-[11px] text-(--text-dim) ml-26">{t('bridge.def.enumNote')}</div>
            </>
          ) : derived ? (
            <>
              <div className={row}>
                <span className={lab}>{t('bridge.def.computeFormula')}</span>
                <input className="ui-input flex-1 font-mono" placeholder={t('bridge.def.formula.ph')} value={s.formula}
                  onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(t) => set({ formula: s.formula + t })} />
              </div>
              <div className="ml-26"><ExprStatus text={s.formula} known={knownRefs} /></div>
              <div className="text-[11px] text-(--text-dim) ml-26">{t('bridge.def.derivedNote')}</div>
            </>
          ) : (
            <>
              <div className={row}>
                <span className={lab}>{t('bridge.def.baseline')}</span>
                {s.baselineRule ? (
                  <span className="text-xs text-(--text-dim)">{t('bridge.def.baselineRule')}</span>
                ) : (
                  <>
                    <input className="ui-input flex-1 font-mono" placeholder={t('bridge.def.baseline.ph')}
                      value={s.baseline} onChange={(e) => set({ baseline: e.target.value })} />
                    <InsertSelect known={knownRefs} onInsert={(t) => set({ baseline: s.baseline + t })} />
                  </>
                )}
              </div>
              {!s.baselineRule && <div className="ml-26"><ExprStatus text={s.baseline} known={knownRefs} /></div>}
              <div className={row}>
                <span className={lab}>{t('bridge.def.decay')}</span>
                {s.decayMode === 'builtin' ? (
                  <span className="text-xs text-(--text-dim)">{t('bridge.def.decay.builtin', { dyn: s.builtinDynamic })}</span>
                ) : (
                  <>
                    <select className="ui-input" value={s.decayMode} onChange={(e) => set({ decayMode: e.target.value as DefState['decayMode'] })}>
                      <option value="linear">{t('bridge.def.decay.linear')}</option>
                      <option value="ease">{t('bridge.def.decay.ease')}</option>
                      <option value="none">{t('bridge.def.decay.none')}</option>
                    </select>
                    {s.decayMode !== 'none' && (
                      <>
                        <span className="text-[11px] text-(--text-dim)">{t('bridge.def.rate')}</span>
                        <input className="ui-input w-20" type="number" step="0.01" value={s.decayRate}
                          onChange={(e) => set({ decayRate: Number(e.target.value) })} />
                        <span className="text-[11px] text-(--text-dim)">{t('bridge.def.perSimMin')}</span>
                      </>
                    )}
                  </>
                )}
              </div>
              <div className={row}>
                <span className={lab}>{t('bridge.def.changeFormula')}</span>
                <select className="ui-input" value={s.formulaUnit} onChange={(e) => set({ formulaUnit: e.target.value as RateUnit })}>
                  {(['每模拟分钟', '每模拟小时', '每模拟天'] as RateUnit[]).map((u) => <option key={u} value={u}>{t(UNIT_KEY[u])}</option>)}
                </select>
                <input className="ui-input flex-1 font-mono" placeholder={t('bridge.def.changeFormula.ph')}
                  value={s.formula} onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(t) => set({ formula: s.formula + t })} />
              </div>
              <div className="ml-26"><ExprStatus text={s.formula} known={knownRefs} /></div>
              <div className="text-[11px] text-(--text-dim) ml-26">{t('bridge.def.rateNote')}</div>
              <div className={row}>
                <span className={lab}>{t('bridge.def.llmAdjustable')}</span>
                <Checkbox checked={s.llm} onChange={(llm) => set({ llm })}>
                  <span className="text-xs">{t('bridge.def.llmAdjustable.desc')}</span>
                </Checkbox>
              </div>
              {s.llm && (
                <>
                  <div className={row}>
                    <span className={lab}>{t('bridge.def.ladder')}</span>
                    {s.ladder.map(([k, v], i) => (
                      <span key={i} className="flex items-center gap-1">
                        <input className="ui-input w-14" value={k}
                          onChange={(e) => set({ ladder: s.ladder.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                        <input className="ui-input w-16" type="number" value={v}
                          onChange={(e) => set({ ladder: s.ladder.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                      </span>
                    ))}
                    <Button size="sm" onClick={() => set({ ladder: [...s.ladder, ['', 0]] })}>+</Button>
                  </div>
                  <div className={`${row} items-start`}>
                    <span className={`${lab} pt-1`}>{t('bridge.def.anchors')}</span>
                    <div className="space-y-1">
                      {s.anchors.map(([k, v], i) => (
                        <div key={i} className="flex items-center gap-1.5">
                          <input className="ui-input w-28" placeholder={t('bridge.def.anchor.ph')} value={k}
                            onChange={(e) => set({ anchors: s.anchors.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                          <input className="ui-input w-20" type="number" value={v}
                            onChange={(e) => set({ anchors: s.anchors.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                          <button className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs"
                            onClick={() => set({ anchors: s.anchors.filter((_, j) => j !== i) })}>✕</button>
                        </div>
                      ))}
                      <Button size="sm" onClick={() => set({ anchors: [...s.anchors, ['', 0]] })}>{t('bridge.def.addAnchor')}</Button>
                      <div className="text-[11px] text-(--text-dim)">{t('bridge.def.anchors.note')}</div>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          <div className="flex items-center gap-2 pt-1">
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void save()}>{t('bridge.def.save')}</Button>
            {isWorldEntry && !isCustom && (
              <Button size="sm" disabled={busy} onClick={() => void removeWorld()} title={t('bridge.def.clearOverride.title')}>{t('bridge.def.clearOverride')}</Button>
            )}
            {isCustom && isWorldEntry && (
              <Button size="sm" disabled={busy} onClick={() => void removeWorld()} title={t('bridge.def.deleteParam.title')}>{t('bridge.def.deleteParam')}</Button>
            )}
            {msg && <span className="text-[11px] text-(--text-dim)">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
