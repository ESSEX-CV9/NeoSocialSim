import { useEffect, useState } from 'react';
import { api } from '../npc/ui.js';
import { btn, btnPrimary, Checkbox, input } from '../../ui.js';
import { checkExpr, unwrapRate, wrapRate, type RateUnit, type RefEntry } from './expr-utils.js';

/**
 * 运作设置卡（平铺可折叠）：编辑一个心情/自定义参数的运作方式（§2.2 参数定义那张表）。
 * 只对注册表参数（mood 组）出现；改动存为**世界级条目**（自定义参数本体 / 对内置的覆盖），
 * 经 PUT /api/params/:key 落盘（服务端复检三道闸）。
 */

type RawEntry = Record<string, unknown>;

interface DefState {
  displayName: string;
  min: number;
  max: number;
  kind: 'cumulative' | 'derived';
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

function toState(key: string, merged: RawEntry): DefState {
  const range = Array.isArray(merged.range) ? (merged.range as number[]) : [0, 100];
  const decay = (merged.decay ?? {}) as { mode?: string; ratePerSimMin?: number; dynamic?: string };
  const rawFormula = typeof merged.formula === 'string' ? merged.formula : '';
  const { expr, unit } = unwrapRate(rawFormula);
  const baseline = merged.baseline;
  return {
    displayName: typeof merged.displayName === 'string' ? merged.displayName : key,
    min: range[0] ?? 0,
    max: range[1] ?? 100,
    kind: merged.kind === 'derived' ? 'derived' : 'cumulative',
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

function toEntry(s: DefState, existing: RawEntry): RawEntry {
  const entry: RawEntry = { ...existing };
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
  if (!text.trim()) {
    return <div className="text-[11px] text-(--dim)">引用参数写 {'{名字}'} 或 {'{ID}'}（如 {'{精力}'}），用「插入参数」选最省事。</div>;
  }
  const r = checkExpr(text, known);
  return (
    <div className="text-[11px] space-x-2">
      {r.used.length > 0 && <span style={{ color: 'var(--green)' }}>✓ 引用了：{r.used.map((x) => `${x.zh}（${x.key}）`).join('、')}</span>}
      {r.unknown.map((x) => (
        <span key={x.u} style={{ color: 'var(--pink)' }}>
          ✗ 不认识「{'{'}{x.u}{'}'}」{x.sug ? `——是不是想写「{${x.sug}}」？` : ''}（有未知引用不能保存）
        </span>
      ))}
      {r.bare.map((b) => (
        <span key={b} style={{ color: 'var(--amber)' }}>⚠ 「{b}」要用花括号引用：{'{'}{b}{'}'}</span>
      ))}
      {r.used.length === 0 && r.unknown.length === 0 && r.bare.length === 0 && <span className="text-(--dim)">纯数字，没引用其他参数。</span>}
    </div>
  );
}

function InsertSelect({ known, onInsert }: { known: RefEntry[]; onInsert: (t: string) => void }) {
  return (
    <select
      className={input}
      value=""
      onChange={(e) => { if (e.target.value) onInsert(`{${e.target.value}}`); }}
    >
      <option value="">插入参数…</option>
      {known.map((r) => <option key={r.key} value={r.zh}>{r.zh}（{r.key}）</option>)}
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
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<DefState>(() => toState(paramKey, merged));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setS(toState(paramKey, merged)); setMsg(null); }, [paramKey, merged]);

  const set = (p: Partial<DefState>): void => setS((prev) => ({ ...prev, ...p }));
  const derived = s.kind === 'derived';

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api(`/api/params/${encodeURIComponent(paramKey)}`, 'PUT', toEntry(s, merged));
      if (res.ok) { setMsg('已保存（世界级）'); onSaved(); }
      else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(`保存失败：${data.error ?? res.status}`);
      }
    } catch (e) {
      setMsg(`保存失败：${String(e)}`);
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

  const digest = derived
    ? '派生型 · 公式现算'
    : `累积型 · ${s.decayMode === 'builtin' ? `内置动态(${s.builtinDynamic})` : s.decayMode === 'none' ? '不自己变' : '回落基线'}${s.formula ? ' + 公式' : ''} · ${s.llm ? `大模型可调（${s.anchors.length} 状态档）` : '大模型不可调'}`;

  const row = 'flex items-center gap-2 flex-wrap';
  const lab = 'w-24 shrink-0 text-[11px] text-(--dim)';

  return (
    <div className="border border-(--border) rounded-xl bg-(--panel) px-3 py-2.5 space-y-2">
      <div className="text-[11px] text-(--dim) flex items-center gap-2 cursor-pointer select-none" onClick={() => setOpen((v) => !v)}>
        <span>{open ? '▾' : '▸'}</span>
        <span className="tracking-wide">运作设置（这个参数怎么算）</span>
        {!open && <span className="opacity-80">{digest}</span>}
        <span className="ml-auto font-mono" title="稳定键：会写进文件和公式，创建后不可改">ID: {paramKey} 🔒</span>
        {!isCustom && <span>内置参数：改动存为这个世界的覆盖</span>}
      </div>
      {open && (
        <div className="space-y-2">
          <div className={row}>
            <span className={lab}>名字 / 范围</span>
            <input className={`${input} w-32`} value={s.displayName} onChange={(e) => set({ displayName: e.target.value })} />
            <input className={`${input} w-18`} type="number" value={s.min} onChange={(e) => set({ min: Number(e.target.value) })} /> ~
            <input className={`${input} w-18`} type="number" value={s.max} onChange={(e) => set({ max: Number(e.target.value) })} />
          </div>
          <div className={row}>
            <span className={lab}>类型</span>
            <label className="text-xs flex items-center gap-1">
              <input type="radio" className="accent-(--blue)" checked={!derived} onChange={() => set({ kind: 'cumulative' })} /> 累积型（有自己存着的值）
            </label>
            <label className="text-xs flex items-center gap-1">
              <input type="radio" className="accent-(--blue)" checked={derived} onChange={() => set({ kind: 'derived' })} /> 派生型（每拍现算，不存值）
            </label>
          </div>

          {derived ? (
            <>
              <div className={row}>
                <span className={lab}>计算公式</span>
                <input className={`${input} flex-1 font-mono`} placeholder="如：100 - {易燃度} * 0.6" value={s.formula}
                  onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(t) => set({ formula: s.formula + t })} />
              </div>
              <div className="ml-26"><ExprStatus text={s.formula} known={knownRefs} /></div>
              <div className="text-[11px] text-(--dim) ml-26">受限算式：四则、min/max/clamp、条件（a ? b : c）。派生型不可被大模型调、不持久存。</div>
            </>
          ) : (
            <>
              <div className={row}>
                <span className={lab}>起始值 / 基线</span>
                {s.baselineRule ? (
                  <span className="text-xs text-(--dim)">（这是"基准 + 系数×性格"式的线性规则，暂不支持面板编辑，需直接改 params.json）</span>
                ) : (
                  <>
                    <input className={`${input} flex-1 font-mono`} placeholder="固定数（如 20）或算式（如 {自我评价} * 0.8）"
                      value={s.baseline} onChange={(e) => set({ baseline: e.target.value })} />
                    <InsertSelect known={knownRefs} onInsert={(t) => set({ baseline: s.baseline + t })} />
                  </>
                )}
              </div>
              {!s.baselineRule && <div className="ml-26"><ExprStatus text={s.baseline} known={knownRefs} /></div>}
              <div className={row}>
                <span className={lab}>自衰减</span>
                {s.decayMode === 'builtin' ? (
                  <span className="text-xs text-(--dim)">内置专属动态（{s.builtinDynamic}），引擎代码维护</span>
                ) : (
                  <>
                    <select className={input} value={s.decayMode} onChange={(e) => set({ decayMode: e.target.value as DefState['decayMode'] })}>
                      <option value="linear">匀速回落到基线</option>
                      <option value="ease">先快后慢回落到基线</option>
                      <option value="none">不自己变（只靠事件/公式推）</option>
                    </select>
                    {s.decayMode !== 'none' && (
                      <>
                        <span className="text-[11px] text-(--dim)">速率</span>
                        <input className={`${input} w-20`} type="number" step="0.01" value={s.decayRate}
                          onChange={(e) => set({ decayRate: Number(e.target.value) })} />
                        <span className="text-[11px] text-(--dim)">/ 每模拟分钟</span>
                      </>
                    )}
                  </>
                )}
              </div>
              <div className={row}>
                <span className={lab}>变化公式</span>
                <select className={input} value={s.formulaUnit} onChange={(e) => set({ formulaUnit: e.target.value as RateUnit })}>
                  {(['每模拟分钟', '每模拟小时', '每模拟天'] as RateUnit[]).map((u) => <option key={u}>{u}</option>)}
                </select>
                <input className={`${input} flex-1 font-mono`} placeholder="可空；如：8 + (100 - {精力}) * 0.05"
                  value={s.formula} onChange={(e) => set({ formula: e.target.value })} />
                <InsertSelect known={knownRefs} onInsert={(t) => set({ formula: s.formula + t })} />
              </div>
              <div className="ml-26"><ExprStatus text={s.formula} known={knownRefs} /></div>
              <div className="text-[11px] text-(--dim) ml-26">写的是速率：此参数按这个速度累积（与自衰减叠加）。存盘统一换算成每模拟分钟。</div>
              <div className={row}>
                <span className={lab}>大模型可调</span>
                <Checkbox checked={s.llm} onChange={(llm) => set({ llm })}>
                  <span className="text-xs">回写 agent 可按下面的刻度调它</span>
                </Checkbox>
              </div>
              {s.llm && (
                <>
                  <div className={row}>
                    <span className={lab}>幅度梯子</span>
                    {s.ladder.map(([k, v], i) => (
                      <span key={i} className="flex items-center gap-1">
                        <input className={`${input} w-14`} value={k}
                          onChange={(e) => set({ ladder: s.ladder.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                        <input className={`${input} w-16`} type="number" value={v}
                          onChange={(e) => set({ ladder: s.ladder.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                      </span>
                    ))}
                    <button className={btn} onClick={() => set({ ladder: [...s.ladder, ['', 0]] })}>+</button>
                  </div>
                  <div className={`${row} items-start`}>
                    <span className={`${lab} pt-1`}>状态档</span>
                    <div className="space-y-1">
                      {s.anchors.map(([k, v], i) => (
                        <div key={i} className="flex items-center gap-1.5">
                          <input className={`${input} w-28`} placeholder="档名（如 爆表）" value={k}
                            onChange={(e) => set({ anchors: s.anchors.map((x, j) => (j === i ? [e.target.value, x[1]] : x)) })} />
                          <input className={`${input} w-20`} type="number" value={v}
                            onChange={(e) => set({ anchors: s.anchors.map((x, j) => (j === i ? [x[0], Number(e.target.value)] : x)) })} />
                          <button className="text-(--dim) hover:text-(--pink) cursor-pointer text-xs"
                            onClick={() => set({ anchors: s.anchors.filter((_, j) => j !== i) })}>✕</button>
                        </div>
                      ))}
                      <button className={btn} onClick={() => set({ anchors: [...s.anchors, ['', 0]] })}>+ 加一个状态档</button>
                      <div className="text-[11px] text-(--dim)">回写 agent 说「拽到某档」用的就是这里的档名和数值；它只能从这些档里选，说不出列表之外的值。</div>
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button className={btnPrimary} disabled={busy} onClick={() => void save()}>保存运作设置</button>
            {isWorldEntry && !isCustom && (
              <button className={btn} disabled={busy} onClick={() => void removeWorld()} title="删掉世界级覆盖，回落全局默认">清除世界覆盖</button>
            )}
            {isCustom && isWorldEntry && (
              <button className={btn} disabled={busy} onClick={() => void removeWorld()} title="删除这个自定义参数">删除参数</button>
            )}
            {msg && <span className="text-[11px] text-(--dim)">{msg}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
