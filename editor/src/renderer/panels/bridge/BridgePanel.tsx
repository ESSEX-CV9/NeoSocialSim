import { useEffect, useMemo, useRef, useState } from 'react';
import type { PanelProps } from '../types.js';
import {
  ALIGNMENT_NAMES,
  REL_NAMES,
  REL_RANGES,
  TRAIT_NAMES,
  type PersonaBand,
  type PersonaOverride,
  type PersonaOverrides,
  type PersonaPromptConfig,
} from '@socialsim/shared';
import { useNpcProfiles } from '../../state/npc-bus.js';
import { useFocusNpc, setFocusNpc } from '../../state/focus-store.js';
import { api, base } from '../npc/ui.js';
import { btn, btnPrimary, input } from '../../ui.js';
import { BandEditor } from './BandEditor.js';
import { DefCard } from './DefCard.js';
import { buildKnownRefs, traitRange, type RefEntry } from './expr-utils.js';

/**
 * 下行桥编辑面板（设计 docs/llm-layer/m5-editor-design.md §3.2；形态经 docs/下行桥编辑-mockup.html 迭代定型）：
 * 左=参数列表（中文名分组；角色作用域下关系区按"人"列条目——人是一级入口）；
 * 右=运作设置卡（注册表参数）+ 横标尺分档（选中档可拖边界）+ 档编辑区（档名/行为指导/结构化例帖/三字段/扩展段）。
 * 作用域：全局默认（写世界的"一般人"）/ 角色覆盖（维度级跟随/覆盖 + 对指定某人的专属关系档）。
 * 覆盖粒度=整条维度（数据模型如此：覆盖整条替换该维度的分档表）。
 */

type Group = 'alignment' | 'traits' | 'mood' | 'rel';
type RawEntry = Record<string, unknown>;

interface Item {
  group: Group;
  key: string;
  zh: string;
  range: [number, number];
  custom?: boolean;
}

const GROUP_LABELS: Record<Group, string> = {
  alignment: '善恶 / 秩序（档案双轴）',
  traits: '性格细项（基本不变）',
  mood: '心情与参数（随模拟实时变）',
  rel: '关系（按人写材料）',
};

const deepCopy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function BridgePanel(_props: PanelProps) {
  const { profiles } = useNpcProfiles();
  const [scope, setScope] = useState<'global' | 'npc'>('global');
  // 选中的角色走跨面板焦点 store——与 NPC 设计器同步（同工作区列表选谁，这里就编谁的材料）。
  const focusHandle = useFocusNpc();
  const handle = focusHandle ?? '';
  const [gcfg, setGcfg] = useState<PersonaPromptConfig | null>(null);
  const [ovAll, setOvAll] = useState<PersonaOverrides>({});
  const [relMap, setRelMap] = useState<Record<string, Record<string, PersonaBand[]>>>({});
  const [params, setParams] = useState<{ global: Record<string, RawEntry>; world: Record<string, RawEntry> } | null>(null);
  const [sel, setSel] = useState<{ group: Group; key: string }>({ group: 'mood', key: 'valence' });
  const [relTarget, setRelTarget] = useState('*');
  const [bandIdx, setBandIdx] = useState(0);
  const [tryV, setTryV] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  async function loadAll(): Promise<void> {
    try {
      const [g, o, p] = await Promise.all([
        api('/api/persona-prompt', 'GET').then((r) => r.json()) as Promise<PersonaPromptConfig>,
        api('/api/persona-overrides', 'GET').then((r) => r.json()) as Promise<PersonaOverrides>,
        api('/api/params', 'GET').then((r) => r.json()) as Promise<{ global: Record<string, RawEntry>; world: Record<string, RawEntry> }>,
      ]);
      setGcfg({ alignment: g.alignment ?? {}, traits: g.traits ?? {}, mood: g.mood ?? {}, rel: g.rel ?? {}, extra: g.extra ?? '' });
      setOvAll(o ?? {});
      setParams(p);
    } catch (e) {
      setMsg(`读取失败：${String(e)}`);
    }
  }
  async function reloadParams(): Promise<void> {
    try {
      setParams((await api('/api/params', 'GET').then((r) => r.json())) as never);
    } catch { /* 保持旧值 */ }
  }
  useEffect(() => { void loadAll(); }, []);
  useEffect(() => {
    if (!handle && profiles?.length) setFocusNpc(profiles[0]!.handle);
  }, [profiles, handle]);
  useEffect(() => {
    if (!handle) return;
    void api(`/api/relations/${encodeURIComponent(handle)}`, 'GET')
      .then((r) => r.json())
      .then((m) => setRelMap((m ?? {}) as never))
      .catch(() => setRelMap({}));
  }, [handle]);

  // ─── 参数清单（中文名分组） ───
  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const { key, zh } of ALIGNMENT_NAMES) out.push({ group: 'alignment', key, zh, range: [-100, 100] });
    for (const { key, zh } of TRAIT_NAMES) out.push({ group: 'traits', key, zh, range: traitRange(key) });
    if (params) {
      const keys = [...Object.keys(params.global), ...Object.keys(params.world).filter((k) => !(k in params.global))];
      for (const k of keys) {
        const merged = { ...params.global[k], ...params.world[k] } as RawEntry;
        const range = Array.isArray(merged.range) ? (merged.range as [number, number]) : [0, 100];
        out.push({
          group: 'mood', key: k,
          zh: typeof merged.displayName === 'string' ? merged.displayName : k,
          range: [range[0] ?? 0, range[1] ?? 100],
          custom: !(k in params.global),
        });
      }
    }
    for (const { key, zh } of REL_NAMES) out.push({ group: 'rel', key, zh, range: REL_RANGES[key] ?? [-100, 100] });
    return out;
  }, [params]);
  const cur = items.find((x) => x.group === sel.group && x.key === sel.key) ?? items[0];

  // ─── 当前分档集（含跟随/覆盖语义） ───
  const ov: PersonaOverride = ovAll[handle] ?? {};
  const globalBands: PersonaBand[] = (gcfg?.[cur?.group ?? 'mood'] ?? {})[cur?.key ?? ''] ?? [];
  const isRel = cur?.group === 'rel';
  /** 编辑语境：global=改全局；follow=角色跟随全局（只读）；override=角色维度覆盖；target=对指定某人。 */
  const ctx: 'global' | 'follow' | 'override' | 'target' = scope === 'global'
    ? 'global'
    : isRel && relTarget !== '*'
      ? 'target'
      : (ov[cur?.group as 'alignment' | 'traits' | 'mood' | 'rel']?.[cur?.key ?? ''] ? 'override' : 'follow');
  const bands: PersonaBand[] = ctx === 'global'
    ? globalBands
    : ctx === 'target'
      ? relMap[relTarget]?.[cur?.key ?? ''] ?? []
      : ctx === 'override'
        ? ov[cur!.group as 'mood']![cur!.key]!
        : globalBands;
  const band = bands[bandIdx];

  function setBands(next: PersonaBand[]): void {
    if (!cur) return;
    if (ctx === 'global') {
      setGcfg((prev) => prev ? { ...prev, [cur.group]: { ...(prev[cur.group] ?? {}), [cur.key]: next } } : prev);
    } else if (ctx === 'target') {
      setRelMap((prev) => ({ ...prev, [relTarget]: { ...(prev[relTarget] ?? {}), [cur.key]: next } }));
    } else {
      setOvAll((prev) => {
        const mine: PersonaOverride = { ...(prev[handle] ?? {}) };
        const g = cur.group as 'alignment' | 'traits' | 'mood' | 'rel';
        mine[g] = { ...(mine[g] ?? {}), [cur.key]: next };
        return { ...prev, [handle]: mine };
      });
    }
  }
  function toOverride(): void {
    setBands(deepCopy(globalBands));
  }
  function clearOverride(): void {
    setOvAll((prev) => {
      const mine: PersonaOverride = { ...(prev[handle] ?? {}) };
      const g = cur!.group as 'mood';
      const dims = { ...(mine[g] ?? {}) };
      delete dims[cur!.key];
      if (Object.keys(dims).length) mine[g] = dims;
      else delete mine[g];
      return { ...prev, [handle]: mine };
    });
    setBandIdx(0);
  }

  // ─── 保存（按当前语境落到对应文件） ───
  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      let res: Response;
      if (ctx === 'global') res = await api('/api/persona-prompt', 'PUT', gcfg);
      else if (ctx === 'target') res = await api(`/api/relations/${encodeURIComponent(handle)}/${encodeURIComponent(relTarget)}`, 'PUT', relMap[relTarget] ?? {});
      else res = await api(`/api/persona-overrides/${encodeURIComponent(handle)}`, 'PUT', ovAll[handle] ?? {});
      setMsg(res.ok
        ? ctx === 'global' ? '已保存全局默认' : ctx === 'target' ? `已保存对 @${relTarget} 的关系档` : '已保存角色覆盖'
        : `保存失败：${res.status}`);
    } catch (e) {
      setMsg(`保存失败：${String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  // ─── 档操作 ───
  function addBand(): void {
    if (!cur) return;
    if (ctx === 'follow') { toOverride(); return; }
    const [lo, hi] = cur.range;
    if (!bands.length) { setBands([{ min: lo, max: hi, behavior: '' }]); setBandIdx(0); return; }
    // 从数值最宽的一档中间切开
    let wi = 0;
    let wspan = -1;
    bands.forEach((b, i) => {
      const span = (b.max ?? hi) - (b.min ?? lo);
      if (span > wspan) { wspan = span; wi = i; }
    });
    const w = bands[wi]!;
    const wLo = w.min ?? lo;
    const wHi = w.max ?? hi;
    const mid = hi - lo <= 1 ? Math.round(((wLo + wHi) / 2) * 100) / 100 : Math.round((wLo + wHi) / 2);
    const next = [...bands];
    next[wi] = { ...w, max: mid };
    next.splice(wi + 1, 0, { min: mid, max: wHi, behavior: '' });
    setBands(next);
    setBandIdx(wi + 1);
  }
  function deleteBand(i: number): void {
    const next = bands.filter((_, j) => j !== i);
    setBands(next);
    setBandIdx(Math.max(0, i - 1));
  }

  const knownRefs: RefEntry[] = useMemo(
    () => buildKnownRefs(items.filter((x) => x.group === 'mood').map((x) => ({ zh: x.zh, key: x.key }))),
    [items],
  );

  if (!gcfg || !params || !cur) return <div className="p-3 text-sm text-(--dim)">{msg ?? '加载下行桥配置…'}</div>;

  const relTargets = Object.keys(relMap);
  const tryValue = tryV ?? (cur.range[0] + cur.range[1]) / 2;
  const hitIdx = bands.findIndex((b) => tryValue >= (b.min ?? cur.range[0]) && tryValue <= (b.max ?? cur.range[1]));
  const mergedEntry = cur.group === 'mood' ? ({ ...params.global[cur.key], ...params.world[cur.key] } as RawEntry) : null;

  return (
    <div className="flex h-full text-(--text) text-sm">
      {/* ─── 左：参数列表 ─── */}
      <div className="w-56 shrink-0 border-r border-(--border) overflow-y-auto py-2 flex flex-col">
        {(['alignment', 'traits', 'mood', 'rel'] as Group[]).map((g) => (
          <div key={g}>
            <div className="px-3 pt-2 pb-1 text-[11px] text-(--dim) tracking-wide">{GROUP_LABELS[g]}</div>
            {g === 'rel' && scope === 'npc' ? (
              <>
                {[{ id: '*', label: '任何人', fb: true }, ...relTargets.map((t) => ({ id: t, label: `@${t}`, fb: false }))].map((t) => {
                  const on = sel.group === 'rel' && relTarget === t.id;
                  const has = t.id === '*'
                    ? Object.values(ov.rel ?? {}).some((b) => !!b?.length)
                    : Object.values(relMap[t.id] ?? {}).some((b) => !!b?.length);
                  return (
                    <div
                      key={t.id}
                      className={`flex items-center gap-2 pl-6 pr-3 py-1.5 cursor-pointer hover:bg-[#1a1d22] ${on ? 'bg-[#15202b] shadow-[inset_3px_0_0_var(--blue)]' : ''}`}
                      onClick={() => { setSel({ group: 'rel', key: 'affinity' }); setRelTarget(t.id); setBandIdx(0); setTryV(null); }}
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={has ? { background: 'var(--green)' } : { border: '1px solid var(--border)' }} />
                      <span className="flex-1 truncate text-xs">{t.label}</span>
                      {t.fb && <span className="text-[10px] text-(--dim) border border-(--border) rounded px-1">兜底模板</span>}
                    </div>
                  );
                })}
                <div
                  className="flex items-center gap-2 pl-6 pr-3 py-1.5 cursor-pointer text-(--blue) text-xs hover:bg-[#1a1d22]"
                  onClick={() => setPickOpen(true)}
                >
                  <span className="w-1.5 h-1.5 rounded-full border border-dashed border-(--blue) shrink-0" />
                  + 指定某人…
                </div>
              </>
            ) : (
              items.filter((x) => x.group === g).map((x) => {
                const on = sel.group === x.group && sel.key === x.key;
                const gb = (gcfg[x.group] ?? {})[x.key]?.length ?? 0;
                const ovHas = scope === 'npc' && !!ov[x.group as 'mood']?.[x.key];
                return (
                  <div
                    key={x.key}
                    className={`flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-[#1a1d22] ${on ? 'bg-[#15202b] shadow-[inset_3px_0_0_var(--blue)]' : ''}`}
                    onClick={() => { setSel({ group: x.group, key: x.key }); setRelTarget('*'); setBandIdx(0); setTryV(null); }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={ovHas ? { background: 'var(--amber)' } : gb ? { background: 'var(--green)' } : { border: '1px solid var(--border)' }} />
                    <span className="flex-1 truncate text-xs">
                      {x.zh}
                      {x.custom && <span className="ml-1 text-[10px] text-(--amber) border border-(--amber) rounded px-1">自定义</span>}
                      {x.group === 'rel' && <span className="ml-1 text-[10px] text-(--dim) border border-(--border) rounded px-1">通用模板</span>}
                    </span>
                    <span className="text-[10px] text-(--dim) font-mono">{x.key}</span>
                  </div>
                );
              })
            )}
          </div>
        ))}
        <div className="px-3 py-3">
          <button className={`${btn} w-full`} onClick={() => setNewOpen(true)}>+ 定义新参数</button>
        </div>
      </div>

      {/* ─── 右：工作区 ─── */}
      <div className="flex-1 min-w-0 overflow-y-auto">
        {/* 顶条：作用域 + 角色 + 保存 */}
        <div className="sticky top-0 z-10 bg-(--panel) border-b border-(--border) px-3 py-2 flex items-center gap-2">
          <div className="flex rounded-lg overflow-hidden border border-(--border)">
            {(['global', 'npc'] as const).map((s) => (
              <button
                key={s}
                className={`px-3 py-1 text-xs cursor-pointer ${scope === s ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
                onClick={() => { setScope(s); setBandIdx(0); }}
              >
                {s === 'global' ? '全局默认' : '角色覆盖'}
              </button>
            ))}
          </div>
          {scope === 'npc' && (
            <select className={input} value={handle} onChange={(e) => { setFocusNpc(e.target.value); setRelTarget('*'); setBandIdx(0); }}>
              {(profiles ?? []).map((p) => <option key={p.handle} value={p.handle}>@{p.handle}</option>)}
            </select>
          )}
          <span className="text-[11px] text-(--dim)">
            {scope === 'global' ? '改这里影响所有角色——写的是这个世界的一般人到了各档会怎样' : '只有已覆盖的维度是这个角色专属，其余跟全局'}
          </span>
          <button className={`${btnPrimary} ml-auto`} disabled={busy || ctx === 'follow'} onClick={() => void save()}>
            {ctx === 'global' ? '保存全局' : ctx === 'target' ? '保存关系档' : '保存角色覆盖'}
          </button>
          {msg && <span className="text-[11px] text-(--dim)">{msg}</span>}
        </div>

        <div className="p-3 space-y-3">
          {/* 参数头 + 运作设置 */}
          <div className="flex items-baseline gap-2">
            <span className="text-base font-bold">{cur.zh}</span>
            <span className="text-[11px] text-(--dim) font-mono">{cur.key}</span>
            <span className="text-[11px] text-(--dim)">范围 {cur.range[0]} ~ {cur.range[1]}</span>
            <button className={`${btn} ml-auto`} onClick={addBand}>+ 加一档</button>
          </div>
          {cur.group === 'mood' && mergedEntry && (
            <DefCard
              paramKey={cur.key}
              merged={mergedEntry}
              isWorldEntry={cur.key in params.world}
              isCustom={!!cur.custom}
              knownRefs={knownRefs}
              onSaved={() => void reloadParams()}
            />
          )}
          {cur.group !== 'mood' && (
            <div className="text-[11px] text-(--dim)">
              {cur.group === 'rel'
                ? '关系数值由关系系统按互动维护——好感是态度冷热，熟悉度是处了多深（随互动累积、随时间衰减）。这里只写"数值到了哪一档该怎么演"。'
                : cur.group === 'alignment'
                  ? '双轴是档案静态值（NPC 设计器数值页设置），这里只写各档的表现材料。'
                  : '性格细项由双轴派生（可在 NPC 设计器覆盖），这里只写各档的表现材料。'}
            </div>
          )}

          {/* 关系维度切换（角色作用域下左栏是"人"，维度在这里切） */}
          {isRel && scope === 'npc' && (
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-(--dim)">维度</span>
              <div className="flex rounded-lg overflow-hidden border border-(--border)">
                {REL_NAMES.map((r) => (
                  <button
                    key={r.key}
                    className={`px-2.5 py-1 text-[11px] cursor-pointer ${sel.key === r.key ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
                    onClick={() => { setSel({ group: 'rel', key: r.key }); setBandIdx(0); setTryV(null); }}
                  >
                    {r.zh}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 关系语境行 */}
          {isRel && (
            <div className="text-[11px] text-(--dim)">
              {scope === 'global'
                ? '全局层不指名任何人——写的是「这个世界一般人对各好感档的人什么态度」。要写对具体某人，切「角色覆盖」、在左栏点那个人。'
                : relTarget === '*'
                  ? <>正在写：<b className="text-(--text)">@{handle} 对「任何人」的兜底模板</b>——没写专属档的人都用这套；再没有才落到全局。</>
                  : <>正在写：<b className="text-(--text)">@{handle} → @{relTarget}</b> 的专属关系。切法可与兜底完全不同；没写到的情况回落「任何人」→ 全局。</>}
            </div>
          )}

          {/* 跟随/覆盖开关（角色作用域、非指定对象） */}
          {scope === 'npc' && ctx !== 'target' && (
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg overflow-hidden border border-(--border)">
                <button className={`px-2.5 py-1 text-[11px] cursor-pointer ${ctx === 'follow' ? 'bg-(--panel2) text-(--text)' : 'bg-(--chip) text-(--dim)'}`} onClick={clearOverride}>
                  跟随全局
                </button>
                <button className={`px-2.5 py-1 text-[11px] cursor-pointer ${ctx === 'override' ? 'bg-(--amber) text-black font-semibold' : 'bg-(--chip) text-(--dim)'}`} onClick={toOverride}>
                  本角色覆盖
                </button>
              </div>
              {ctx === 'follow' && <span className="text-[11px] text-(--dim)">此维度跟随全局（下方只读）。点「本角色覆盖」以全局为底稿开写专属版本——覆盖粒度是整条维度。</span>}
            </div>
          )}

          {/* 标尺 */}
          <Ruler
            bands={bands}
            range={cur.range}
            selIdx={bandIdx}
            hitIdx={tryV === null ? -1 : hitIdx}
            readOnly={ctx === 'follow'}
            onSelect={setBandIdx}
            onChange={setBands}
          />
          {/* 试值 */}
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-(--dim) shrink-0">试一个值</span>
            <input
              type="range"
              className="flex-1 accent-(--green)"
              min={cur.range[0]} max={cur.range[1]} step={cur.range[1] - cur.range[0] <= 1 ? 0.01 : 1}
              value={tryValue}
              onChange={(e) => setTryV(Number(e.target.value))}
            />
            <span className="w-12 text-right tabular-nums text-xs" style={{ color: 'var(--green)' }}>
              {cur.range[1] - cur.range[0] <= 1 ? tryValue.toFixed(2) : Math.round(tryValue)}
            </span>
            <span className="text-[11px] text-(--dim)">绿框 = 此值命中的档</span>
          </div>

          {/* 档编辑 */}
          {bands.length === 0 ? (
            <div className="text-center py-8 text-(--dim)">
              <div className="mb-2">
                {ctx === 'target'
                  ? `对 @${relTarget} 还没有专属分档——没有就用「任何人」的，再没有用全局。`
                  : `「${cur.zh}」${ctx === 'override' ? '的角色覆盖' : ''}还没有分档——没分档 = 数值只驱动引擎，不产生提示词材料。`}
              </div>
              <button className={btnPrimary} onClick={addBand}>切第一档（先覆盖整个范围）</button>
            </div>
          ) : band ? (
            <BandEditor
              band={band}
              readOnly={ctx === 'follow'}
              onChange={(b) => setBands(bands.map((x, i) => (i === bandIdx ? b : x)))}
              onDelete={() => deleteBand(bandIdx)}
            />
          ) : (
            <div className="text-(--dim) text-xs">点标尺上的一档开始编辑。</div>
          )}
        </div>
      </div>

      {pickOpen && (
        <AccountPicker
          exclude={[handle, ...relTargets]}
          onPick={(t) => {
            setRelMap((prev) => ({ ...prev, [t]: { affinity: [] } }));
            setSel({ group: 'rel', key: 'affinity' });
            setRelTarget(t);
            setBandIdx(0);
            setPickOpen(false);
          }}
          onClose={() => setPickOpen(false)}
        />
      )}
      {newOpen && (
        <NewParamModal
          onCreated={(key) => { setNewOpen(false); void reloadParams().then(() => { setSel({ group: 'mood', key }); setBandIdx(0); }); }}
          onClose={() => setNewOpen(false)}
        />
      )}
    </div>
  );
}

/** 横标尺：一档一块（按数值定位），选中档两端有可拖拽的边界把手。 */
function Ruler({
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
        // 钳位：本档不压扁；有邻档时邻档也不压扁。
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
      {/* 尺体 56px：8px 上留白 + 40px 档块（对齐 docs/下行桥编辑-mockup.html 的 .ruler/.rband） */}
      <div ref={ref} className="relative select-none" style={{ height: 56 }}>
        {/* 凹陷轨道：未被档覆盖的区间可读（空档=不产材料） */}
        <div className="absolute rounded-lg" style={{ left: 0, right: 0, top: 8, height: 40, background: 'var(--panel2)' }} />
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
                border: `1px solid ${on ? 'var(--blue)' : 'var(--border)'}`,
                background: on ? '#15202b' : 'var(--chip)',
                boxShadow: i === hitIdx ? 'inset 0 0 0 2px var(--green)' : undefined,
              }}
              onClick={() => onSelect(i)}
            >
              <div className="text-xs font-semibold truncate">{b.name?.trim() || '（未命名档）'}</div>
              <div className="text-[10px] text-(--dim) tabular-nums truncate">{fmt(bLo)} ~ {fmt(bHi)}</div>
            </div>
          );
        })}
        {/* 选中档的边界把手：边界上一根 3px 细杆（悬浮变蓝），浮在档块之上、不侵入内容（mockup .handle） */}
        {selBand && !readOnly && (['min', 'max'] as const).map((edge) => {
          const v = edge === 'min' ? (selBand.min ?? lo) : (selBand.max ?? hi);
          return (
            <div
              key={edge}
              className="absolute z-10 group flex justify-center cursor-ew-resize"
              style={{ left: `calc(${pct(v)}% - 5.5px)`, top: 2, height: 52, width: 11 }}
              onMouseDown={(e) => dragEdge(selIdx, edge, e)}
              title="拖动调整边界"
            >
              <span className="w-0.75 rounded bg-(--dim) group-hover:bg-(--blue)" />
            </div>
          );
        })}
      </div>
      <div className="relative h-4 text-[10px] text-(--dim) tabular-nums">
        {[0, 1, 2, 3, 4].map((k) => (
          <span key={k} className="absolute -translate-x-1/2" style={{ left: `${k * 25}%` }}>
            {fmt(lo + ((hi - lo) * k) / 4)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** 指定某人：账号选择弹窗（roster 来自编辑器后端代理的公开账号列表）。 */
function AccountPicker({ exclude, onPick, onClose }: { exclude: string[]; onPick: (handle: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<{ handle: string; displayName: string }[] | null>(null);
  useEffect(() => {
    void fetch(`${base()}/api/users?limit=100`)
      .then((r) => r.json())
      .then((d: { items?: { handle: string; displayName: string }[] }) => setUsers(d.items ?? []))
      .catch(() => setUsers([]));
  }, []);
  const list = (users ?? []).filter(
    (u) => !exclude.includes(u.handle) && (!q || u.handle.toLowerCase().includes(q.toLowerCase()) || u.displayName.toLowerCase().includes(q.toLowerCase())),
  );
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-96 max-h-[80vh] bg-(--panel) border border-(--border) rounded-xl p-4 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">指定某人 · 选择账号</div>
        <input className={`${input} w-full`} autoFocus placeholder="搜索昵称 / @handle…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="overflow-y-auto space-y-0.5">
          {users === null && <div className="text-(--dim) text-xs p-2">加载账号…</div>}
          {list.map((u) => (
            <div key={u.handle} className="flex items-center gap-2.5 px-2 py-1.5 rounded-lg cursor-pointer hover:bg-[#1a1d22]" onClick={() => onPick(u.handle)}>
              <span className="w-8 h-8 rounded-full bg-(--chip) border border-(--border) flex items-center justify-center font-bold text-xs shrink-0">
                {u.displayName?.[0] ?? u.handle[0]}
              </span>
              <span>
                <div className="text-xs font-semibold">{u.displayName}</div>
                <div className="text-[11px] text-(--dim)">@{u.handle}</div>
              </span>
            </div>
          ))}
          {users !== null && !list.length && <div className="text-(--dim) text-xs p-2">没有匹配的账号</div>}
        </div>
        <div className="flex justify-end"><button className={btn} onClick={onClose}>取消</button></div>
      </div>
    </div>
  );
}

/** 定义新参数弹窗：最小三项（名字/ID/范围/类型），细节创建后在「运作设置」卡里平铺配置。 */
function NewParamModal({ onCreated, onClose }: { onCreated: (key: string) => void; onClose: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [min, setMin] = useState(0);
  const [max, setMax] = useState(100);
  const [kind, setKind] = useState<'cumulative' | 'derived'>('cumulative');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(): Promise<void> {
    setBusy(true);
    setErr(null);
    const entry: Record<string, unknown> = kind === 'cumulative'
      ? { displayName: name.trim(), range: [min, max], kind, baseline: min, decay: { mode: 'none' }, llmAdjustable: false }
      : { displayName: name.trim(), range: [min, max], kind };
    try {
      const res = await api(`/api/params/${encodeURIComponent(key.trim())}`, 'PUT', entry);
      if (res.ok) onCreated(key.trim());
      else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setErr(data.error ?? `HTTP ${res.status}`);
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  const row = 'flex items-center gap-2';
  const lab = 'w-20 shrink-0 text-[11px] text-(--dim)';
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-105 bg-(--panel) border border-(--border) rounded-xl p-4 flex flex-col gap-2.5" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">定义新参数</div>
        <div className={row}>
          <span className={lab}>名字</span>
          <input className={`${input} flex-1`} autoFocus placeholder="如：恰饭压力" value={name}
            onChange={(e) => { setName(e.target.value); if (!keyTouched) setKey(e.target.value.replace(/[^A-Za-z0-9_一-龥]/g, '')); }} />
        </div>
        <div className={row}>
          <span className={lab}>ID（稳定键）</span>
          <input className={`${input} flex-1 font-mono`} placeholder="随名字自动带出，可改成英文" value={key}
            onChange={(e) => { setKey(e.target.value); setKeyTouched(true); }} />
        </div>
        <div className="text-[11px] text-(--dim) ml-22">ID 会写进文件和公式、创建后不可改；名字随时可改，公式和面板自动跟着显示新名字。</div>
        <div className={row}>
          <span className={lab}>取值范围</span>
          <input className={`${input} w-20`} type="number" value={min} onChange={(e) => setMin(Number(e.target.value))} /> ~
          <input className={`${input} w-20`} type="number" value={max} onChange={(e) => setMax(Number(e.target.value))} />
        </div>
        <div className={row}>
          <span className={lab}>类型</span>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--blue)" checked={kind === 'cumulative'} onChange={() => setKind('cumulative')} /> 累积型
          </label>
          <label className="text-xs flex items-center gap-1">
            <input type="radio" className="accent-(--blue)" checked={kind === 'derived'} onChange={() => setKind('derived')} /> 派生型
          </label>
        </div>
        <div className="text-[11px] text-(--dim) ml-22">创建后在「运作设置」里配起始值、公式、大模型刻度，再切分档写提示词材料。</div>
        {err && <div className="text-[11px]" style={{ color: 'var(--pink)' }}>{err}</div>}
        <div className="flex justify-end gap-2">
          <button className={btn} onClick={onClose}>取消</button>
          <button className={btnPrimary} disabled={busy || !name.trim() || !key.trim()} onClick={() => void create()}>创建参数</button>
        </div>
      </div>
    </div>
  );
}
