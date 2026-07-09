import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import { infoOn } from '../state/info-store.js';

/**
 * 确定性层调参面板（docs/editor-redesign.md §7）：分组浏览全局默认 tuning 值 + 世界级覆盖。
 * 全局默认（data/global-config/defaults.json）只读参考；改的是这个世界的覆盖（tuning.json，深合并盖默认）。
 * 留空 = 用默认；填了 = 这个世界用你的值。命名空间（mood/reaction/cascade…）分组折叠、可搜索、可只看已覆盖。
 */

type Leaf = { path: string[]; group: string; rel: string; def: unknown };

/** 递归摊平：叶子 = 基本类型或数组；跳过 _ 开头的注释键；对象继续下钻。 */
function flatten(obj: unknown, prefix: string[] = []): Leaf[] {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const out: Leaf[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k.startsWith('_')) continue; // 注释键（_note/_moodNote…）
    const path = [...prefix, k];
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      out.push(...flatten(v, path));
    } else {
      out.push({ path, group: path[0]!, rel: path.slice(1).join('.') || path[0]!, def: v });
    }
  }
  return out;
}

function getAt(obj: unknown, path: string[]): unknown {
  let cur: unknown = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
function setAt(root: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> {
  const next = structuredClone(root);
  let cur = next;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i]!;
    if (cur[k] === null || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[path[path.length - 1]!] = value;
  return next;
}
function deleteAt(root: Record<string, unknown>, path: string[]): Record<string, unknown> {
  const next = structuredClone(root);
  const stack: Array<{ obj: Record<string, unknown>; key: string }> = [];
  let cur = next;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i]!;
    if (cur[k] === null || typeof cur[k] !== 'object') return next; // 路径不存在
    stack.push({ obj: cur, key: k });
    cur = cur[k] as Record<string, unknown>;
  }
  delete cur[path[path.length - 1]!];
  // 剪掉变空的父对象。
  for (let i = stack.length - 1; i >= 0; i--) {
    const { obj, key } = stack[i]!;
    if (Object.keys(obj[key] as Record<string, unknown>).length === 0) delete obj[key];
    else break;
  }
  return next;
}

/** 把输入字符串按默认值类型解析；空=撤销（undefined）；非法=抛错标记（Symbol）。 */
const INVALID = Symbol('invalid');
function parseInput(raw: string, def: unknown): unknown | typeof INVALID | undefined {
  if (raw.trim() === '') return undefined;
  if (typeof def === 'number') { const n = Number(raw); return Number.isFinite(n) ? n : INVALID; }
  if (typeof def === 'boolean') return raw === 'true' ? true : raw === 'false' ? false : INVALID;
  if (typeof def === 'string') return raw;
  try { return JSON.parse(raw); } catch { return INVALID; } // 数组/对象
}
function displayValue(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) || (v !== null && typeof v === 'object')) return JSON.stringify(v);
  return String(v);
}

export function TuningPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [defaults, setDefaults] = useState<Record<string, unknown> | null>(null);
  const [overrides, setOverrides] = useState<Record<string, unknown>>({});
  const [dirty, setDirty] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState('');
  const [onlyOverridden, setOnlyOverridden] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, string>>({}); // 编辑中的原始输入（按 path.join）

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/tuning`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const d = (await r.json()) as { defaults?: Record<string, unknown>; overrides?: Record<string, unknown> };
      setDefaults(d.defaults ?? {});
      setOverrides(d.overrides ?? {});
      setDrafts({});
      setDirty(false);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => { void reload(); }, [reload]);

  const leaves = useMemo(() => (defaults ? flatten(defaults) : []), [defaults]);
  const groups = useMemo(() => [...new Set(leaves.map((l) => l.group))], [leaves]);

  if (!defaults) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载调参…'}</div>;

  const key = (l: Leaf): string => l.path.join('.');
  const overrideOf = (l: Leaf): unknown => getAt(overrides, l.path);
  const isOverridden = (l: Leaf): boolean => overrideOf(l) !== undefined;

  const qLower = q.trim().toLowerCase();
  const visible = leaves.filter((l) => {
    if (onlyOverridden && !isOverridden(l)) return false;
    if (qLower && !key(l).toLowerCase().includes(qLower)) return false;
    return true;
  });
  const visibleGroups = groups.filter((g) => visible.some((l) => l.group === g));

  const commitEdit = (l: Leaf, raw: string): void => {
    const parsed = parseInput(raw, l.def);
    if (parsed === INVALID) return; // 保留 draft（红框），不落
    setOverrides((prev) => (parsed === undefined ? deleteAt(prev, l.path) : setAt(prev, l.path, parsed)));
    setDirty(true);
    setDrafts((d) => { const n = { ...d }; delete n[key(l)]; return n; });
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const r = await fetch(`${backend}/api/tuning`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ overrides }),
      });
      if (!r.ok) { const j = (await r.json().catch(() => ({}))) as { error?: string }; setErr(j.error ?? `保存失败 ${r.status}`); return; }
      const d = (await r.json()) as { overrides?: Record<string, unknown> };
      setOverrides(d.overrides ?? {});
      setDrafts({});
      setDirty(false);
      setErr(null);
    } finally {
      setSaving(false);
    }
  };

  const overriddenCount = leaves.filter(isOverridden).length;

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-equalizer-line text-(--blue)" />
        <span className="font-semibold">确定性调参</span>
        <span className="text-(--dim)">{overriddenCount} 项已覆盖 / {leaves.length}</span>
        <div className="flex items-center gap-1.5 bg-(--panel2) border border-(--border) rounded px-2 py-0.5 ml-2">
          <i className="ri-search-line text-(--dim)" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜键名…" spellCheck={false} className="w-40 bg-transparent outline-none text-xs" />
        </div>
        <label className="flex items-center gap-1 cursor-pointer text-(--dim) hover:text-(--text)" {...infoOn('只显示这个世界改过（覆盖了默认）的项。')}>
          <input type="checkbox" checked={onlyOverridden} onChange={(e) => setOnlyOverridden(e.target.checked)} /> 只看已覆盖
        </label>
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className={`ml-auto px-2 py-0.5 rounded border cursor-pointer text-xs disabled:cursor-default ${dirty ? 'border-(--blue) text-(--blue) hover:bg-[#15202b]' : 'border-(--border) text-(--dim)'}`}
        >
          <i className="ri-save-line" /> {saving ? '保存中…' : dirty ? '保存' : '已保存'}
        </button>
      </div>

      {err && <p className="px-3 py-1.5 text-(--pink) text-xs">{err}</p>}

      <div className="flex-1 overflow-y-auto text-xs">
        <p className="px-3 py-1.5 text-[11px] text-(--dim)">留空的用全局默认；填了值 = 这个世界用你的值（深合并覆盖）。</p>
        {visibleGroups.map((g) => {
          const rows = visible.filter((l) => l.group === g);
          const isCollapsed = collapsed.has(g);
          const gOverridden = rows.filter(isOverridden).length;
          return (
            <div key={g} className="border-b border-(--border)">
              <button
                onClick={() => setCollapsed((s) => { const n = new Set(s); n.has(g) ? n.delete(g) : n.add(g); return n; })}
                className="flex items-center gap-1.5 w-full px-3 py-1.5 text-left bg-(--panel2) hover:bg-[#1a1d22] cursor-pointer sticky top-0 z-10"
              >
                <i className={isCollapsed ? 'ri-arrow-right-s-line' : 'ri-arrow-down-s-line'} />
                <span className="font-semibold">{g}</span>
                <span className="text-(--dim)">{rows.length}{gOverridden ? ` · ${gOverridden} 覆盖` : ''}</span>
              </button>
              {!isCollapsed && rows.map((l) => {
                const ov = overrideOf(l);
                const overridden = ov !== undefined;
                const k = key(l);
                const raw = drafts[k] ?? (overridden ? displayValue(ov) : '');
                const invalid = raw.trim() !== '' && parseInput(raw, l.def) === INVALID;
                return (
                  <div key={k} className="flex items-center gap-2 px-3 py-1 hover:bg-[#15171b]">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[11px]" title={k}>{l.rel}</div>
                      <div className="text-(--dim) text-[10px]">默认 <span className="font-mono">{displayValue(l.def)}</span></div>
                    </div>
                    <input
                      value={raw}
                      onChange={(e) => setDrafts((d) => ({ ...d, [k]: e.target.value }))}
                      onBlur={(e) => commitEdit(l, e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { commitEdit(l, (e.target as HTMLInputElement).value); (e.target as HTMLInputElement).blur(); } }}
                      placeholder={displayValue(l.def)}
                      spellCheck={false}
                      title={typeof l.def === 'boolean' ? '填 true / false（留空=默认）' : Array.isArray(l.def) || (l.def !== null && typeof l.def === 'object') ? '填 JSON（留空=默认）' : '留空=默认'}
                      className={`w-40 shrink-0 bg-(--panel) border rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums outline-none ${invalid ? 'border-(--pink)' : overridden ? 'border-(--blue)' : 'border-(--border)'} focus:border-(--blue)`}
                    />
                    <button
                      onClick={() => { setOverrides((prev) => deleteAt(prev, l.path)); setDrafts((d) => { const n = { ...d }; delete n[k]; return n; }); setDirty(true); }}
                      disabled={!overridden}
                      title="恢复默认"
                      className="text-(--dim) hover:text-(--text) cursor-pointer disabled:opacity-25 disabled:cursor-default"
                    >
                      <i className="ri-arrow-go-back-line text-[13px]" />
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })}
        {visible.length === 0 && <p className="px-3 py-4 text-(--dim)">没有匹配的项。</p>}
      </div>
    </div>
  );
}
