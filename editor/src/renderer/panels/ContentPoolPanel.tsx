import { useEffect, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { DRIVING_MODES, POOL_DIM_SHAPE, POOL_DIM_LENGTH, type GrammarSlot, type Fragment, type PoolGrammarRef } from '@socialsim/shared';
import { runPreview, setPreviewSource, type PreviewReq } from '../state/preview-bus.js';
import { usePoolsView, reloadPools, type PoolsView, type Scope } from '../state/pools-bus.js';
import { FragmentListEditor } from './FragmentEditor.js';

/**
 * 内容池面板（单一面板）：一个内容池浏览器——可切 池/语法/组件 tab，分组列表 + 编辑器。
 * 语法用卡片条编辑：组件可从另一个内容池面板（组件 tab）拖入槽位；槽位详情用小选择窗选组件、
 * 用勾选其它槽位来组互斥组。组件/语法/池都支持分组（=子文件夹）。
 *
 * 布局（左内容池 | 右上内容池 | 右下预览器）由 dockview 预设布局编排（layouts/presets「内容池」），
 * 预览结果经 preview-bus 推到独立的预览器面板，不在本面板内部出。
 * 默认 tab 可由 dockview 面板参数 `params.tab` 指定（预设用它让右侧那格默认组件 tab）。
 */

type Tab = 'pool' | 'grammar' | 'component';

/** 准用门槛可勾选项 = 吃内容池的驱动模式（确定性阶段：纯模拟器 / 一次性氛围）。
 *  半 LLM / 纯 LLM 内容由 LLM 生成、不碰池子，故池子准用门槛里不列它们。 */
const POOL_MODE_OPTIONS = DRIVING_MODES.filter((m) => m.consumesPools);
const NEW = ' new';
const input = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
const btn = 'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer';
const btnPrimary = 'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer';
const DND_COMPONENT = 'application/x-pool-component';

/** 约定维度的固定取值（形态 / 篇幅）：给下拉，防自由文本打错导致池静默选不中。其余维度键自由填。 */
const SHAPE_VALUES = ['standalone', 'reply', 'quote'];
const LENGTH_VALUES = ['short', 'long'];
/** 通用/绑定占位符（运行时由内联组件或话题绑定解析）：占位符校验时视为有来源，避免误报。 */
const GENERIC_PLACEHOLDERS = ['slang', 'pos_word', 'neg_word', 'target_faction', '主体', '卖点', '黑点', '话题'];
/** 某维度键的约定取值（含当前值兜底，避免 legacy 值被下拉吞掉）；无约定返回 null（走自由文本）。 */
function dimOptions(key: string, cur: string): string[] | null {
  const k = key.trim();
  const base = k === POOL_DIM_SHAPE ? SHAPE_VALUES : k === POOL_DIM_LENGTH ? LENGTH_VALUES : null;
  if (!base) return null;
  return base.includes(cur) || cur === '' ? base : [...base, cur];
}

function api(path: string, body?: unknown): Promise<Response> {
  const url = `${window.editor.backendUrl}${path}`;
  if (body === undefined) return fetch(url);
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

const GROUP_COLORS = ['#e0a458', '#6cb6ff', '#7ee787', '#ff7b72', '#d2a8ff', '#79c0ff'];
function colorOf(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length]!;
}

export function ContentPoolPanel(props: IDockviewPanelProps) {
  const { view, error } = usePoolsView(); // 跨面板共享：任何面板保存后所有面板同步刷新
  const defaultTab = ((props.params as { tab?: Tab } | undefined)?.tab) ?? 'grammar';

  useEffect(() => { void reloadPools(); }, []);

  if (error && !view) return <div className="p-3.5"><p className="text-(--pink) text-sm">编辑器后端不可达：{error}</p></div>;
  if (!view) return <div className="p-3.5"><p className="text-(--dim) text-sm">加载中…</p></div>;

  return <PoolBrowser view={view} defaultTab={defaultTab} onSaved={reloadPools} onPreview={runPreview} />;
}

// ============ 内容池浏览器 ============

interface BrowserProps {
  view: PoolsView;
  defaultTab: Tab;
  onSaved: () => Promise<void> | void;
  onPreview: (pool: unknown, grammars?: Record<string, unknown>) => void;
}

type PreviewFn = (pool: unknown, grammars?: Record<string, unknown>) => void;
interface EditorProps { view: PoolsView; sel: string; onSaved: () => Promise<void> | void; onSelect: (k: string) => void }

function PoolBrowser({ view, defaultTab, onSaved, onPreview }: BrowserProps) {
  const [tab, setTab] = useState<Tab>(defaultTab);
  const [sel, setSel] = useState<string | null>(null);

  const items: { key: string; scope: Scope; group: string; sub: string }[] =
    tab === 'pool' ? view.pools.map((p) => ({ key: p.id, scope: p.scope, group: p.group, sub: dimLabel(p.dimensions) }))
    : tab === 'grammar' ? view.grammars.map((g) => ({ key: g.name, scope: g.scope, group: g.group, sub: `${g.slots.length} 槽` }))
    : view.components.map((c) => ({ key: c.name, scope: c.scope, group: c.group, sub: `${c.fragments.length} 片段` }));

  const layer = tab === 'pool' ? 'pool' : tab === 'grammar' ? 'grammar' : 'component';

  async function moveTo(key: string, scope: Scope, fromGroup: string, toGroup: string) {
    if (fromGroup === toGroup) return;
    const entry = findEntryBody(view, layer, key);
    if (entry === undefined) return;
    await api('/api/content-pools/save', { layer, key, entry, scope, group: toGroup });
    await api('/api/content-pools/delete', { layer, key, scope, group: fromGroup });
    await onSaved();
  }

  return (
    <div className="flex h-full">
      {/* 左栏：tab + 分组列表 */}
      <div className="w-60 shrink-0 border-r border-(--border) flex flex-col min-h-0">
        <div className="flex border-b border-(--border) shrink-0">
          {(['pool', 'grammar', 'component'] as Tab[]).map((t) => (
            <button key={t} className={`flex-1 py-2 text-xs cursor-pointer ${tab === t ? 'text-(--text) border-b-2 border-(--blue)' : 'text-(--dim)'}`} onClick={() => { setTab(t); setSel(null); }}>
              {t === 'pool' ? '池' : t === 'grammar' ? '语法' : '组件'}
            </button>
          ))}
        </div>
        <GroupedList items={items} layer={layer} sel={sel} onSelect={setSel} onMove={moveTo} />
      </div>
      {/* 右栏：编辑器 */}
      <div className="flex-1 overflow-y-auto min-w-0">
        {sel === null && <p className="text-(--dim) text-xs p-3">选一项编辑，或点左侧「新建」。</p>}
        {sel !== null && tab === 'pool' && <PoolEditor view={view} sel={sel} onSaved={onSaved} onSelect={setSel} onPreview={onPreview} />}
        {sel !== null && tab === 'grammar' && <GrammarEditor view={view} sel={sel} onSaved={onSaved} onSelect={setSel} onPreview={onPreview} />}
        {sel !== null && tab === 'component' && <ComponentEditor view={view} sel={sel} onSaved={onSaved} onSelect={setSel} />}
      </div>
    </div>
  );
}

function GroupedList({ items, layer, sel, onSelect, onMove }: {
  items: { key: string; scope: Scope; group: string; sub: string }[];
  layer: 'pool' | 'grammar' | 'component';
  sel: string | null;
  onSelect: (k: string) => void;
  onMove: (key: string, scope: Scope, fromGroup: string, toGroup: string) => void;
}) {
  const groups = [...new Set(items.map((it) => it.group))].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropG, setDropG] = useState<string | null>(null);

  function onDropTo(g: string, e: React.DragEvent) {
    e.preventDefault(); setDropG(null);
    const raw = e.dataTransfer.getData('application/x-pool-move');
    if (!raw) return;
    try { const m = JSON.parse(raw) as { layer: string; key: string; scope: Scope; group: string }; if (m.layer === layer) onMove(m.key, m.scope, m.group, g); } catch { /* ignore */ }
  }

  return (
    <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1 min-h-0">
      <button className={`${btn} w-full mb-1`} onClick={() => onSelect(NEW)}><i className="ri-add-line" /> 新建</button>
      {groups.map((g) => (
        <div key={g}>
          <div
            className={`flex items-center gap-1 text-[11px] text-(--dim) px-1 py-0.5 rounded ${dropG === g ? 'bg-(--blue) text-white' : ''}`}
            onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-pool-move')) { e.preventDefault(); setDropG(g); } }}
            onDragLeave={() => setDropG((p) => (p === g ? null : p))}
            onDrop={(e) => onDropTo(g, e)}
          >
            <button onClick={() => setCollapsed((c) => ({ ...c, [g]: !c[g] }))} className="cursor-pointer">
              <i className={collapsed[g] ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} />
            </button>
            <span className="truncate">{g === '' ? '未分组' : g}</span>
            <span className="ml-auto opacity-60">{items.filter((it) => it.group === g).length}</span>
          </div>
          {!collapsed[g] && items.filter((it) => it.group === g).map((it) => (
            <button
              key={it.key}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-pool-move', JSON.stringify({ layer, key: it.key, scope: it.scope, group: it.group }));
                if (layer === 'component') e.dataTransfer.setData(DND_COMPONENT, it.key);
              }}
              className={`w-full text-left pl-5 pr-2 py-1 rounded-lg border text-xs cursor-pointer ${sel === it.key ? 'bg-(--chip) border-(--blue)' : 'bg-transparent border-(--border) hover:bg-(--chip)'}`}
              onClick={() => onSelect(it.key)}
            >
              <div className="flex items-center gap-1.5">
                <span className="truncate">{it.key}</span>
                {it.scope === 'global' && <span className="ml-auto text-[10px] text-(--amber)" title="全局层">全局</span>}
              </div>
              <div className="text-(--dim) text-[11px] truncate">{it.sub}</div>
            </button>
          ))}
        </div>
      ))}
      {!items.length && <p className="text-(--dim) text-xs px-1 py-2">暂无，点「新建」。</p>}
    </div>
  );
}

function dimLabel(d: Record<string, string>): string {
  return Object.entries(d).map(([k, v]) => `${k}=${v}`).join(' · ');
}
function findEntryBody(view: PoolsView, layer: string, key: string): unknown {
  if (layer === 'component') { const c = view.components.find((x) => x.name === key); return c ? c.fragments.map((f) => (Object.keys(f).length === 1 ? f.text : f)) : undefined; }
  if (layer === 'grammar') { const g = view.grammars.find((x) => x.name === key); return g ? { slots: g.slots } : undefined; }
  const p = view.pools.find((x) => x.id === key);
  if (!p) return undefined;
  const body: Record<string, unknown> = { dimensions: p.dimensions, grammars: p.grammars };
  if (p.allowedModes) body.allowedModes = p.allowedModes;
  if (p.fragments) body.fragments = p.fragments;
  return body;
}
function groupsOf(view: PoolsView, layer: string, scope: Scope): string[] {
  const arr = layer === 'component' ? view.components : layer === 'grammar' ? view.grammars : view.pools;
  return [...new Set(arr.filter((e) => e.scope === scope && e.group).map((e) => e.group))].sort();
}

/** 池条目 → 保存用主体（可覆盖 grammars / fragments，供引用更新重写）。 */
function poolSaveBody(p: PoolsView['pools'][number], override?: { grammars?: PoolGrammarRef[]; fragments?: Record<string, Fragment[]> }): Record<string, unknown> {
  const body: Record<string, unknown> = { dimensions: p.dimensions, grammars: override?.grammars ?? p.grammars };
  if (p.allowedModes) body.allowedModes = p.allowedModes;
  const frags = override?.fragments ?? p.fragments;
  if (frags && Object.keys(frags).length) body.fragments = frags;
  return body;
}

/** 重命名组件：更新引用它的语法（槽位组件名）与池（片段覆盖键）。返回受影响条目数。 */
async function updateComponentRefs(view: PoolsView, oldName: string, newName: string): Promise<number> {
  let n = 0;
  for (const g of view.grammars) {
    if (!g.slots.some((s) => s.components.includes(oldName))) continue;
    const slots = g.slots.map((s) => ({ ...s, components: s.components.map((c) => (c === oldName ? newName : c)) }));
    await api('/api/content-pools/save', { layer: 'grammar', key: g.name, entry: { slots }, scope: g.scope, group: g.group });
    n++;
  }
  for (const p of view.pools) {
    if (!p.fragments || !(oldName in p.fragments)) continue;
    const fragments: Record<string, Fragment[]> = {};
    for (const [k, fr] of Object.entries(p.fragments)) fragments[k === oldName ? newName : k] = fr;
    await api('/api/content-pools/save', { layer: 'pool', key: p.id, entry: poolSaveBody(p, { fragments }), scope: p.scope, group: p.group });
    n++;
  }
  return n;
}

/** 重命名语法：更新引用它的池（grammars[].ref）。返回受影响池数。 */
async function updateGrammarRefs(view: PoolsView, oldName: string, newName: string): Promise<number> {
  let n = 0;
  for (const p of view.pools) {
    if (!p.grammars.some((g) => g.ref === oldName)) continue;
    const grammars = p.grammars.map((g) => (g.ref === oldName ? { ...g, ref: newName } : g));
    await api('/api/content-pools/save', { layer: 'pool', key: p.id, entry: poolSaveBody(p, { grammars }), scope: p.scope, group: p.group });
    n++;
  }
  return n;
}

/** scope 选择器（新建可选层；编辑现有时改 = 移层）。 */
function ScopeField({ value, onChange }: { value: Scope; onChange: (s: Scope) => void }) {
  return (
    <Field label="所在层（全局=入 git 跨世界共享；世界=仅本世界）">
      <select className={`${input} w-28`} value={value} onChange={(e) => onChange(e.target.value as Scope)}>
        <option value="world">世界</option>
        <option value="global">全局</option>
      </select>
    </Field>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><label className="block text-(--dim) text-[11px] mb-1">{label}</label>{children}</div>;
}
function GroupField({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <Field label="分组（留空=未分组；输入新名=新建分组）">
      <input className={`${input} w-60`} value={value} list="grp-opts" placeholder="分组名" onChange={(e) => onChange(e.target.value)} />
      <datalist id="grp-opts">{options.map((g) => <option key={g} value={g} />)}</datalist>
    </Field>
  );
}

// ============ 池编辑器 ============

function PoolEditor({ view, sel, onSaved, onSelect, onPreview }: EditorProps & { onPreview: PreviewFn }) {
  const existing = sel === NEW ? null : view.pools.find((p) => p.id === sel) ?? null;
  const [id, setId] = useState('');
  const [dims, setDims] = useState<[string, string][]>([]);
  const [allowedModes, setAllowedModes] = useState<string[]>([]);
  const [grammars, setGrammars] = useState<{ ref: string; weight: number }[]>([]);
  const [overrides, setOverrides] = useState<{ uid: number; comp: string; frags: Fragment[] }[]>([]);
  const [group, setGroup] = useState('');
  const [scope, setScope] = useState<Scope>('world');
  const [msg, setMsg] = useState<string | null>(null);
  const uidRef = useRef(0);

  useEffect(() => {
    setMsg(null);
    if (existing) {
      setId(existing.id); setDims(Object.entries(existing.dimensions)); setAllowedModes(existing.allowedModes ?? []);
      setGrammars(existing.grammars.map((g) => ({ ref: g.ref, weight: g.weight ?? 1 }))); setGroup(existing.group); setScope(existing.scope);
      setOverrides(Object.entries(existing.fragments ?? {}).map(([comp, frags]) => ({ uid: uidRef.current++, comp, frags })));
    } else {
      setId(''); setDims([['形态', 'standalone']]); setAllowedModes([]); setGrammars([]); setGroup(''); setScope('world'); setOverrides([]);
    }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  function buildBody(): Record<string, unknown> {
    const dimensions: Record<string, string> = {};
    for (const [k, v] of dims) if (k.trim()) dimensions[k.trim()] = v;
    const body: Record<string, unknown> = { dimensions, allowedModes, grammars: grammars.filter((g) => g.ref.trim()).map((g) => ({ ref: g.ref.trim(), weight: g.weight })) };
    const fragments: Record<string, Fragment[]> = {};
    for (const ov of overrides) { const c = ov.comp.trim(); if (c && ov.frags.length) fragments[c] = ov.frags; }
    if (Object.keys(fragments).length) body.fragments = fragments;
    return body;
  }
  function buildReq(): PreviewReq | null {
    const body = buildBody();
    return (body.grammars as unknown[]).length ? { pool: { id: id.trim() || '_preview', ...body } } : null;
  }
  const buildReqRef = useRef(buildReq);
  buildReqRef.current = buildReq; // 每次渲染更新，使预览器「再来一个」实时取最新草稿
  function doPreview() {
    const req = buildReq();
    if (!req) { setMsg('先加至少一个语法再预览。'); return; }
    setPreviewSource(() => buildReqRef.current());
    onPreview(req.pool);
  }
  async function save() {
    const pid = id.trim();
    if (!pid) { setMsg('请填池子名。'); return; }
    const res = await api('/api/content-pools/save', { layer: 'pool', key: pid, entry: buildBody(), scope, group });
    if (!res.ok) { setMsg(`保存失败：${res.status}`); return; }
    if (existing && (existing.id !== pid || existing.scope !== scope || existing.group !== group))
      await api('/api/content-pools/delete', { layer: 'pool', key: existing.id, scope: existing.scope, group: existing.group });
    setMsg('已保存（模拟器热重载即生效）。'); await onSaved(); onSelect(pid);
  }
  async function remove() {
    if (!existing) return;
    const res = await api('/api/content-pools/delete', { layer: 'pool', key: existing.id, scope: existing.scope, group: existing.group });
    if (res.ok) { await onSaved(); onSelect(NEW); } else setMsg(`删除失败：${res.status}`);
  }

  return (
    <div className="space-y-3 p-3">
      {!existing && <p className="text-(--dim) text-xs">新池：① 设维度（形态必填，决定顶层/回复/引用）② 勾准用驱动模式（没勾谁都不能用）③ 加至少一个语法。对象池另在「片段覆盖」写 主体/卖点/黑点。</p>}
      <div className="flex gap-3 flex-wrap">
        <Field label="池子名（可改名）"><input className={`${input} w-60`} value={id} onChange={(e) => setId(e.target.value)} placeholder="池子名（建议 类型-语气-篇幅）" /></Field>
        <ScopeField value={scope} onChange={setScope} />
        <GroupField value={group} onChange={setGroup} options={groupsOf(view, 'pool', scope)} />
      </div>
      <Field label="维度（如 领域 / 模式 / 形态）">
        {dims.map(([k, v], i) => {
          const opts = dimOptions(k, v);
          return (
            <div key={i} className="flex gap-1.5 mb-1">
              <input className={`${input} w-32`} value={k} placeholder="键" onChange={(e) => setDims(dims.map((d, j) => (j === i ? [e.target.value, d[1]] : d)))} />
              {opts ? (
                <select className={`${input} flex-1`} value={v} onChange={(e) => setDims(dims.map((d, j) => (j === i ? [d[0], e.target.value] : d)))}>
                  {opts.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input className={`${input} flex-1`} value={v} placeholder="值" onChange={(e) => setDims(dims.map((d, j) => (j === i ? [d[0], e.target.value] : d)))} />
              )}
              <button className={btn} onClick={() => setDims(dims.filter((_, j) => j !== i))}><i className="ri-delete-bin-line" /></button>
            </div>
          );
        })}
        <button className={btn} onClick={() => setDims([...dims, ['', '']])}><i className="ri-add-line" /> 加维度</button>
      </Field>
      <Field label="准用驱动模式（没勾 = 谁都不能用）">
        <div className="flex gap-3">
          {POOL_MODE_OPTIONS.map((m) => (
            <label key={m.key} className="flex items-center gap-1.5 text-xs cursor-pointer">
              <input type="checkbox" checked={allowedModes.includes(m.key)} onChange={(e) => setAllowedModes(e.target.checked ? [...allowedModes, m.key] : allowedModes.filter((x) => x !== m.key))} />
              {m.label}
            </label>
          ))}
        </div>
      </Field>
      <Field label="语法（引用 + 权重）">
        {grammars.map((g, i) => (
          <div key={i} className="flex gap-1.5 mb-1">
            <select className={`${input} flex-1`} value={g.ref} onChange={(e) => setGrammars(grammars.map((x, j) => (j === i ? { ...x, ref: e.target.value } : x)))}>
              <option value="">（选语法）</option>
              {view.grammars.map((gr) => <option key={gr.name} value={gr.name}>{gr.name}</option>)}
            </select>
            <input className={`${input} w-16`} type="number" step="0.1" value={g.weight} onChange={(e) => setGrammars(grammars.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)))} />
            <button className={btn} onClick={() => setGrammars(grammars.filter((_, j) => j !== i))}><i className="ri-delete-bin-line" /></button>
          </div>
        ))}
        <button className={btn} onClick={() => setGrammars([...grammars, { ref: '', weight: 1 }])}><i className="ri-add-line" /> 加语法</button>
      </Field>
      <Field label="片段覆盖（对象池的 主体 / 卖点 / 黑点 等：只在本池生效，占位符 {组件名} 解析到这里）">
        <div className="space-y-2">
          {overrides.map((ov) => (
            <div key={ov.uid} className="rounded-lg border border-(--border) p-2 space-y-1.5">
              <div className="flex items-center gap-1.5">
                <input className={`${input} w-40`} value={ov.comp} placeholder="组件名（如 主体 / 卖点 / 黑点）"
                  onChange={(e) => setOverrides((arr) => arr.map((x) => (x.uid === ov.uid ? { ...x, comp: e.target.value } : x)))} />
                <button className={`${btn} text-(--pink)`} onClick={() => setOverrides((arr) => arr.filter((x) => x.uid !== ov.uid))}><i className="ri-delete-bin-line" /> 删覆盖</button>
              </div>
              <FragmentListEditor initial={ov.frags} resetKey={`pool:${sel}:${ov.uid}`}
                onChange={(frags) => setOverrides((arr) => arr.map((x) => (x.uid === ov.uid ? { ...x, frags } : x)))}
                knownKeys={new Set([...view.components.map((c) => c.name), ...overrides.map((o) => o.comp.trim()).filter(Boolean), ...GENERIC_PLACEHOLDERS])} />

            </div>
          ))}
          <button className={btn} onClick={() => setOverrides([...overrides, { uid: uidRef.current++, comp: '', frags: [] }])}><i className="ri-add-line" /> 加片段覆盖</button>
        </div>
      </Field>
      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} onClick={doPreview}><i className="ri-eye-line" /> 预览</button>
        <button className={btn} onClick={() => void save()}><i className="ri-save-line" /> 保存</button>
        {existing && <button className={`${btn} text-(--pink)`} onClick={() => void remove()}><i className="ri-delete-bin-line" /> 删除</button>}
      </div>
      {msg && <p className="text-(--dim) text-xs">{msg}</p>}
    </div>
  );
}

// ============ 语法编辑器（卡片条 + 拖入 + 槽位详情）============

interface EditSlot { components: string[]; weights: Record<string, number>; pct: number; group: string; expr: string }

function GrammarEditor({ view, sel, onSaved, onSelect, onPreview }: EditorProps & { onPreview: PreviewFn }) {
  const existing = sel === NEW ? null : view.grammars.find((g) => g.name === sel) ?? null;
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [scope, setScope] = useState<Scope>('world');
  const [slots, setSlots] = useState<EditSlot[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    setMsg(null); setEditing(null); setPicker(false);
    if (existing) {
      setName(existing.name); setGroup(existing.group); setScope(existing.scope);
      setSlots(existing.slots.map((s) => {
        const weights: Record<string, number> = {};
        (s.weights ?? []).forEach((w, i) => { const c = s.components[i]; if (c !== undefined) weights[c] = w; });
        return { components: s.components, weights, group: s.group ?? '', expr: typeof s.prob === 'string' ? s.prob : '', pct: typeof s.prob === 'number' ? Math.round(s.prob * 100) : s.optional ? 50 : 100 };
      }));
    } else { setName(''); setGroup(''); setScope('world'); setSlots([]); }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  function setSlot(i: number, patch: Partial<EditSlot>) { setSlots((arr) => arr.map((s, j) => (j === i ? { ...s, ...patch } : s))); }
  function move(i: number, d: number) { const j = i + d; if (j < 0 || j >= slots.length) return; const a = [...slots]; [a[i], a[j]] = [a[j]!, a[i]!]; setSlots(a); setEditing(j); }
  function addSlot(comp?: string) { setSlots((a) => [...a, { components: comp ? [comp] : [], weights: {}, pct: 100, group: '', expr: '' }]); }
  function dropOnSlot(i: number, e: React.DragEvent) {
    const c = e.dataTransfer.getData(DND_COMPONENT); if (!c) return; e.preventDefault();
    setSlot(i, { components: slots[i]!.components.includes(c) ? slots[i]!.components : [...slots[i]!.components, c] });
  }

  // 互斥组：勾选其它槽位 → 共享一个自动组 id
  function toggleExclusive(i: number, j: number) {
    setSlots((arr) => {
      const a = arr.map((s) => ({ ...s }));
      const same = a[i]!.group && a[i]!.group === a[j]!.group;
      if (same) { a[j]!.group = ''; }
      else { const gid = a[i]!.group || a[j]!.group || nextGid(a); a[i]!.group = gid; a[j]!.group = gid; }
      // 清理：组内 <2 成员则解散
      for (const gid of new Set(a.map((s) => s.group).filter(Boolean))) {
        if (a.filter((s) => s.group === gid).length < 2) a.forEach((s) => { if (s.group === gid) s.group = ''; });
      }
      return a;
    });
  }

  function buildSlots(): GrammarSlot[] {
    return slots.filter((s) => s.components.length).map((s) => {
      const slot: GrammarSlot = { components: s.components };
      const ws = s.components.map((c) => s.weights[c] ?? 1);
      if (s.components.length > 1 && ws.some((w) => w !== 1)) slot.weights = ws; // 等权则省略
      if (s.group.trim()) slot.group = s.group.trim();
      if (s.expr.trim()) slot.prob = s.expr.trim();
      else if (s.pct < 100) slot.prob = Number((s.pct / 100).toFixed(3));
      return slot;
    });
  }
  async function save() {
    const nm = name.trim();
    if (!nm) { setMsg('请填语法名。'); return; }
    const res = await api('/api/content-pools/save', { layer: 'grammar', key: nm, entry: { slots: buildSlots() }, scope, group });
    if (!res.ok) { setMsg(`保存失败：${res.status}`); return; }
    let extra = '';
    if (existing) {
      const renamed = existing.name !== nm;
      if (renamed) { const n = await updateGrammarRefs(view, existing.name, nm); extra = `，已更新 ${n} 个池的引用`; }
      if (renamed || existing.scope !== scope || existing.group !== group)
        await api('/api/content-pools/delete', { layer: 'grammar', key: existing.name, scope: existing.scope, group: existing.group });
    }
    setMsg(`已保存${extra}。`); await onSaved(); onSelect(nm);
  }
  async function remove() {
    if (!existing) return;
    const res = await api('/api/content-pools/delete', { layer: 'grammar', key: existing.name, scope: existing.scope, group: existing.group });
    if (res.ok) { await onSaved(); onSelect(NEW); } else setMsg(`删除失败：${res.status}`);
  }
  function buildReq(): PreviewReq | null {
    const built = buildSlots(); if (!built.length) return null;
    const gname = name.trim() || '_preview_g';
    return { pool: { id: '_preview', dimensions: { 形态: 'standalone' }, grammars: [{ ref: gname }] }, grammars: { [gname]: { slots: built } } };
  }
  const buildReqRef = useRef(buildReq);
  buildReqRef.current = buildReq; // 每次渲染更新，使预览器「再来一个」实时取最新草稿
  function doPreview() {
    const req = buildReq();
    if (!req) { setMsg('先加至少一个有组件的槽位。'); return; }
    setPreviewSource(() => buildReqRef.current());
    onPreview(req.pool, req.grammars);
  }

  return (
    <div className="space-y-3 p-3">
      {!existing && <p className="text-(--dim) text-xs">新语法：从右上「组件」区把组件拖进槽位，或点「加槽位」再选组件。槽位左→右=成文顺序。</p>}
      <div className="flex gap-3 flex-wrap">
        <Field label="语法名（可改名，自动更新池引用）"><input className={`${input} w-52`} value={name} onChange={(e) => setName(e.target.value)} placeholder="语法名" /></Field>
        <ScopeField value={scope} onChange={setScope} />
        <GroupField value={group} onChange={setGroup} options={groupsOf(view, 'grammar', scope)} />
      </div>

      <Field label="槽位（左→右=成文顺序；从右上组件区可拖入；点卡片编辑）">
        <div className="flex flex-wrap items-stretch gap-1.5">
          {slots.map((s, i) => {
            const badge = [s.group ? '互斥' : '', s.expr.trim() ? '高级' : s.pct < 100 ? `${s.pct}%` : ''].filter(Boolean).join(' · ') || '总是';
            const col = s.group ? colorOf(s.group) : 'var(--dim)';
            return (
              <div key={i} className="flex items-center gap-1">
                <div
                  className={`min-w-24 max-w-44 rounded-lg border px-2 py-1.5 cursor-pointer ${editing === i ? 'border-(--blue) bg-(--chip)' : 'border-(--border) bg-(--panel)'}`}
                  onClick={() => setEditing(editing === i ? null : i)}
                  onDragOver={(e) => { if (e.dataTransfer.types.includes(DND_COMPONENT)) e.preventDefault(); }}
                  onDrop={(e) => dropOnSlot(i, e)}
                >
                  <div className="text-xs truncate">{s.components.length ? s.components.join(' · ') : <span className="text-(--pink)">拖组件进来</span>}</div>
                  <div className="text-[10px] mt-0.5" style={{ color: col }}>{badge}{s.components.length > 1 ? ' · 多选一' : ''}</div>
                  <div className="flex gap-1 mt-1 text-(--dim)">
                    <button title="左移" onClick={(e) => { e.stopPropagation(); move(i, -1); }}><i className="ri-arrow-left-s-line" /></button>
                    <button title="右移" onClick={(e) => { e.stopPropagation(); move(i, 1); }}><i className="ri-arrow-right-s-line" /></button>
                    <button title="删除" className="ml-auto text-(--pink)" onClick={(e) => { e.stopPropagation(); setSlots(slots.filter((_, j) => j !== i)); setEditing(null); }}><i className="ri-close-line" /></button>
                  </div>
                </div>
                {i < slots.length - 1 && <i className="ri-arrow-right-line text-(--dim)" />}
              </div>
            );
          })}
          <div
            className="min-w-20 self-stretch rounded-lg border border-dashed border-(--border) flex items-center justify-center text-(--dim) text-xs cursor-pointer hover:border-(--blue)"
            onClick={() => { addSlot(); setEditing(slots.length); }}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(DND_COMPONENT)) e.preventDefault(); }}
            onDrop={(e) => { const c = e.dataTransfer.getData(DND_COMPONENT); if (c) { e.preventDefault(); addSlot(c); } }}
          >
            <i className="ri-add-line" /> 加槽位
          </div>
        </div>
      </Field>

      {editing !== null && slots[editing] && (
        <div className="bg-(--panel) border border-(--border) rounded-xl p-3 space-y-2.5">
          <div className="text-xs font-semibold">槽位 {editing + 1} 设置</div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-(--dim) text-[11px]">组件：</span>
            {slots[editing]!.components.map((c) => (
              <span key={c} className="px-2 py-0.5 rounded-full text-xs bg-(--blue) text-white flex items-center gap-1">
                {c}
                {slots[editing]!.components.length > 1 && (
                  <input
                    type="number" min={0} step="0.1" title="权重（越大越常被选中）"
                    value={slots[editing]!.weights[c] ?? 1}
                    onChange={(e) => setSlot(editing, { weights: { ...slots[editing]!.weights, [c]: Number(e.target.value) } })}
                    className="w-10 bg-white/20 rounded px-1 text-white text-[11px] outline-none"
                  />
                )}
                <button onClick={() => setSlot(editing, { components: slots[editing]!.components.filter((x) => x !== c) })}><i className="ri-close-line" /></button>
              </span>
            ))}
            <button className={btn} onClick={() => setPicker(true)}><i className="ri-add-line" /> 选组件</button>
            {slots[editing]!.components.length > 1 && <span className="text-(--dim) text-[11px]">（多个 = 多选一；数字 = 被选中权重）</span>}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-(--dim) text-[11px] w-24">槽位出现概率</span>
            <input type="range" min={0} max={100} value={slots[editing]!.pct} onChange={(e) => setSlot(editing, { pct: Number(e.target.value) })} disabled={!!slots[editing]!.expr.trim()} />
            <span className="text-xs w-10 text-right">{slots[editing]!.pct}%</span>
            {slots[editing]!.group && <span className="text-(--dim) text-[11px]">（互斥组里也按各自概率掷，至多出一个）</span>}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-(--dim) text-[11px] w-24">或用表达式</span>
            <input className={`${input} flex-1`} value={slots[editing]!.expr} placeholder="如 slangDensity 或 slangDensity * 0.6（填了则覆盖上面的固定概率）"
              onChange={(e) => setSlot(editing, { expr: e.target.value })} />
          </div>
          {slots[editing]!.expr.trim() && (
            <div className="text-[11px] text-(--amber)">表达式优先于固定概率；变量（如 slangDensity）运行时由性格（黑话浓度）提供，预览时由预览器顶部「预览变量」设。</div>
          )}
          <div>
            <div className="text-(--dim) text-[11px] mb-1">与哪些槽位互斥（同组按槽位顺序，靠前的先掷、中了靠后的就不出）</div>
            <div className="flex flex-wrap gap-1.5">
              {slots.map((s, j) => {
                if (j === editing) return null;
                const on = !!slots[editing]!.group && slots[editing]!.group === s.group;
                return (
                  <button
                    key={j}
                    onClick={() => toggleExclusive(editing, j)}
                    className={`px-2 py-0.5 rounded-full text-xs border cursor-pointer ${on ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border) text-(--text)'}`}
                  >
                    槽{j + 1} {s.components[0] ?? '空'}
                  </button>
                );
              })}
              {slots.length < 2 && <span className="text-(--dim) text-[11px]">至少两个槽位才能组互斥</span>}
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} onClick={doPreview}><i className="ri-eye-line" /> 预览</button>
        <button className={btn} onClick={() => void save()}><i className="ri-save-line" /> 保存</button>
        {existing && <button className={`${btn} text-(--pink)`} onClick={() => void remove()}><i className="ri-delete-bin-line" /> 删除</button>}
      </div>
      {msg && <p className="text-(--dim) text-xs">{msg}</p>}

      {picker && editing !== null && (
        <ComponentPicker
          view={view}
          selected={slots[editing]!.components}
          onToggle={(c) => setSlot(editing, { components: slots[editing]!.components.includes(c) ? slots[editing]!.components.filter((x) => x !== c) : [...slots[editing]!.components, c] })}
          onClose={() => setPicker(false)}
        />
      )}
    </div>
  );
}

function nextGid(slots: { group: string }[]): string {
  let n = 1;
  const used = new Set(slots.map((s) => s.group).filter(Boolean));
  while (used.has(`g${n}`)) n++;
  return `g${n}`;
}

// 组件小选择窗（按分组、可搜索、勾选）
function ComponentPicker({ view, selected, onToggle, onClose }: { view: PoolsView; selected: string[]; onToggle: (c: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const comps = view.components.filter((c) => c.name.includes(q));
  const groups = [...new Set(comps.map((c) => c.group))].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-(--panel) border border-(--border) rounded-xl p-3 w-96 max-h-[70vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 mb-2">
          <i className="ri-search-line text-(--dim)" />
          <input autoFocus className={`${input} flex-1`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜组件" />
          <button className={btn} onClick={onClose}>完成</button>
        </div>
        <div className="overflow-y-auto space-y-2">
          {groups.map((g) => (
            <div key={g}>
              <div className="text-[11px] text-(--dim) mb-1">{g === '' ? '未分组' : g}</div>
              <div className="flex flex-wrap gap-1.5">
                {comps.filter((c) => c.group === g).map((c) => {
                  const on = selected.includes(c.name);
                  return <button key={c.name + c.scope} className={`px-2 py-0.5 rounded-full text-xs border cursor-pointer ${on ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border)'}`} onClick={() => onToggle(c.name)}>{c.name}</button>;
                })}
              </div>
            </div>
          ))}
          {!comps.length && <p className="text-(--dim) text-xs">没有匹配的组件。</p>}
        </div>
      </div>
    </div>
  );
}

// ============ 组件编辑器 ============

function ComponentEditor({ view, sel, onSaved, onSelect }: EditorProps) {
  const existing = sel === NEW ? null : view.components.find((c) => c.name === sel) ?? null;
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [scope, setScope] = useState<Scope>('world');
  const [frags, setFrags] = useState<Fragment[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    setMsg(null);
    if (existing) { setName(existing.name); setGroup(existing.group); setScope(existing.scope); }
    else { setName(''); setGroup(''); setScope('world'); }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    const nm = name.trim();
    if (!nm) { setMsg('请填组件名。'); return; }
    const res = await api('/api/content-pools/save', { layer: 'component', key: nm, entry: frags, scope, group });
    if (!res.ok) { setMsg(`保存失败：${res.status}`); return; }
    let extra = '';
    if (existing) {
      const renamed = existing.name !== nm;
      if (renamed) { const n = await updateComponentRefs(view, existing.name, nm); extra = `，已更新 ${n} 处语法/池引用（占位符文本 {${existing.name}} 需手动改，会黄字告警）`; }
      if (renamed || existing.scope !== scope || existing.group !== group)
        await api('/api/content-pools/delete', { layer: 'component', key: existing.name, scope: existing.scope, group: existing.group });
    }
    setMsg(`已保存（模拟器热重载即生效）${extra}。`); await onSaved(); onSelect(nm);
  }
  async function remove() {
    if (!existing) return;
    const res = await api('/api/content-pools/delete', { layer: 'component', key: existing.name, scope: existing.scope, group: existing.group });
    if (res.ok) { await onSaved(); onSelect(NEW); } else setMsg(`删除失败：${res.status}`);
  }

  return (
    <div className="space-y-3 p-3">
      {!existing && <p className="text-(--dim) text-xs">新组件：填名字 + 候选片段（每条一句/词）。被语法的槽位引用、或被占位符 {'{组件名}'} 内联引用。</p>}
      <div className="flex gap-3 flex-wrap">
        <Field label="组件名（可改名，自动更新引用）"><input className={`${input} w-52`} value={name} onChange={(e) => setName(e.target.value)} placeholder="组件名" /></Field>
        <ScopeField value={scope} onChange={setScope} />
        <GroupField value={group} onChange={setGroup} options={groupsOf(view, 'component', scope)} />
      </div>
      <Field label="候选片段（每条文本可含 {组件名} 占位符；点标签按钮设腔调偏好等高级标签）">
        <FragmentListEditor initial={existing?.fragments ?? []} resetKey={`comp:${sel}`} onChange={setFrags}
          knownKeys={new Set([...view.components.map((c) => c.name), ...GENERIC_PLACEHOLDERS])} />
      </Field>
      <div className="flex items-center gap-2 pt-1">
        <button className={btn} onClick={() => void save()}><i className="ri-save-line" /> 保存</button>
        {existing && <button className={`${btn} text-(--pink)`} onClick={() => void remove()}><i className="ri-delete-bin-line" /> 删除</button>}
      </div>
      {msg && <p className="text-(--dim) text-xs">{msg}</p>}
    </div>
  );
}
