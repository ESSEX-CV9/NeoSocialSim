import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import type { AmbientActivity, AmbientAnchorDef, AmbientEntryView } from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';

/**
 * 人口册面板（docs/m5-ambient-population.md）：世界的氛围人口——锚点氛围号（作者声明的常驻面孔）
 * 与长尾氛围号（生成的路人）。上区管锚点声明（作者配置，直写 ambient-anchors.json，可一键同步实体化）；
 * 下区看全部条目（皮 + 人设素描 + 露脸记账 + 发言摘录），人设素描与活跃档就地可改
 * （经模拟器控制口写名册，单写者原则；模拟器没跑时只读并提示）。
 */

const POLL_MS = 5000;

const ACTIVITY_OPTIONS: Array<[string, string]> = [
  ['', '全天'],
  ['day', '白天'],
  ['night', '夜间'],
];

const LAYER_FILTERS = [
  ['all', '全部'],
  ['anchor', '锚点'],
  ['longtail', '长尾'],
] as const;

export function RosterPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [entries, setEntries] = useState<AmbientEntryView[]>([]);
  const [anchors, setAnchors] = useState<AmbientAnchorDef[]>([]);
  const [layer, setLayer] = useState<(typeof LAYER_FILTERS)[number][0]>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [simOnline, setSimOnline] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    async function poll(): Promise<void> {
      try {
        const [r1, r2] = await Promise.all([
          fetch(`${backend}/api/ambient/roster`),
          fetch(`${backend}/api/ambient/anchors`),
        ]);
        if (!r1.ok) throw new Error(`backend ${r1.status}`);
        const roster = (await r1.json()) as { entries: AmbientEntryView[] };
        const anc = r2.ok ? ((await r2.json()) as { anchors: AmbientAnchorDef[] }) : { anchors: [] };
        // 模拟器在不在跑决定条目可不可改：探一次控制口代理（404/503 即离线）。
        const probe = await fetch(`${backend}/api/ambient/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: '__probe__' }),
        });
        if (alive) {
          setEntries(roster.entries);
          setAnchors(anc.anchors);
          setSimOnline(probe.status !== 503);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(String(e instanceof Error ? e.message : e));
      }
    }
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [backend, reloadNonce]);

  const reload = useCallback(() => setReloadNonce((n) => n + 1), []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => (layer === 'anchor' ? e.anchor : layer === 'longtail' ? !e.anchor : true))
      .filter((e) => !q || e.handle.toLowerCase().includes(q) || e.displayName.toLowerCase().includes(q) || (e.sketch ?? '').toLowerCase().includes(q));
  }, [entries, layer, query]);

  const anchorCount = entries.filter((e) => e.anchor).length;

  return (
    <div className="flex h-full min-h-0 flex-col text-xs text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--panel2)">
        <i className="ri-group-2-line text-(--blue)" />
        <span className="font-semibold">人口册</span>
        <span className="text-(--dim)">锚点 {anchorCount} · 长尾 {entries.length - anchorCount}</span>
        <div className="flex gap-1 ml-2">
          {LAYER_FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setLayer(k)} className={`px-1.5 py-0.5 rounded border cursor-pointer ${layer === k ? 'border-(--blue) text-(--blue)' : 'border-(--border) text-(--dim) hover:text-(--text)'}`}>
              {label}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜昵称 / @handle / 人设"
          className="ml-auto w-48 bg-(--panel) border border-(--border) rounded px-2 py-0.5"
        />
      </div>

      {error && <p className="px-3 py-2 text-(--pink)">{error}</p>}
      {!simOnline && !error && (
        <p className="px-3 py-1.5 border-b border-(--border) text-(--dim)">
          <i className="ri-plug-line" /> 模拟器未运行——条目为上次落盘快照，人设素描与活跃档暂不可改，锚点声明仍可编辑（下次开世界生效）。
        </p>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        <AnchorsSection backend={backend} anchors={anchors} simOnline={simOnline} onChanged={reload} />
        <div className="px-3 py-1.5 border-b border-(--border) text-(--dim) bg-(--panel2)">条目（{shown.length}）</div>
        {shown.length === 0 && (
          <p className="px-3 py-3 text-(--dim)">这一层还没有账号——长尾号由模拟器按需现造入册；锚点号在上方声明后同步。</p>
        )}
        {shown.map((e) => (
          <EntryRow key={e.userId} entry={e} backend={backend} simOnline={simOnline} onChanged={reload} />
        ))}
      </div>
    </div>
  );
}

/** 锚点声明区：作者配置的常驻面孔——列表 + 新增/删除 + 存盘 + 同步实体化。 */
function AnchorsSection({ backend, anchors, simOnline, onChanged }: { backend: string; anchors: AmbientAnchorDef[]; simOnline: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<AmbientAnchorDef[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rows = draft ?? anchors;
  const dirty = draft !== null;

  function edit(i: number, patch: { handle?: string; displayName?: string; sketch?: string; language?: string | undefined; activity?: AmbientActivity | undefined; follows?: string[] | undefined }): void {
    const next = rows.map((a, j) => {
      if (j !== i) return a;
      const merged: Record<string, unknown> = { ...a, ...patch };
      if (merged.language === undefined) delete merged.language; // 清空即删键（exactOptionalPropertyTypes 口径）
      if (merged.activity === undefined) delete merged.activity;
      if (merged.follows === undefined) delete merged.follows;
      return merged as unknown as AmbientAnchorDef;
    });
    setDraft(next);
  }

  async function save(): Promise<void> {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/ambient/anchors`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anchors: rows.map((a) => ({ ...a, activity: a.activity || undefined })) }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? `backend ${r.status}`);
      }
      setDraft(null);
      setMsg('已存盘');
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  async function sync(): Promise<void> {
    setSyncing(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/ambient/sync-anchors`, { method: 'POST' });
      const j = (await r.json()) as { ok?: boolean; created?: number; updated?: number; error?: string };
      if (!r.ok || !j.ok) throw new Error(r.status === 503 ? '模拟器未运行' : j.error ?? `backend ${r.status}`);
      setMsg(`已同步：新建 ${j.created ?? 0} 号、回灌 ${j.updated ?? 0} 号`);
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="border-b border-(--border)">
      <div className="flex items-center gap-2 px-3 py-1.5 bg-(--panel2)">
        <button onClick={() => setOpen((v) => !v)} className="text-(--dim) hover:text-(--text) cursor-pointer">
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
        </button>
        <span className="font-semibold">锚点声明</span>
        <span className="text-(--dim)">{rows.length} 条 · 世界该有的常驻面孔</span>
        <div className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--green,#3ba55c)">{msg}</span>}
          {err && <span className="text-(--pink)">{err}</span>}
          <button
            onClick={() => setDraft([...rows, { handle: '', displayName: '', sketch: '' }])}
            className="px-1.5 py-0.5 rounded border border-(--border) text-(--dim) hover:text-(--text) cursor-pointer"
          >
            <i className="ri-add-line" /> 新增
          </button>
          <button
            onClick={() => void save()}
            disabled={!dirty || saving}
            className="px-1.5 py-0.5 rounded border border-(--blue) text-(--blue) cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            {saving ? '存盘中…' : '存盘'}
          </button>
          <button
            onClick={() => void sync()}
            disabled={!simOnline || dirty || syncing}
            title={dirty ? '先存盘再同步' : simOnline ? '按声明建号入册 / 回灌已有条目' : '模拟器未运行'}
            className="px-1.5 py-0.5 rounded border border-(--green,#3ba55c) text-(--green,#3ba55c) cursor-pointer disabled:opacity-40 disabled:cursor-default"
          >
            {syncing ? '同步中…' : '同步实体化'}
          </button>
        </div>
      </div>
      {open && rows.length === 0 && (
        <p className="px-3 py-2 text-(--dim)">还没有锚点声明——新闻号、机构号这类"世界一定要有的面孔"写在这里（要脾气的写成 NPC 档案，不写这里）。</p>
      )}
      {open &&
        rows.map((a, i) => (
          <div key={i} className="flex items-center gap-1.5 px-3 py-1.5 border-t border-[#15171b]">
            <input
              value={a.displayName}
              onChange={(e) => edit(i, { displayName: e.target.value })}
              placeholder="昵称"
              className="w-28 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5"
            />
            <span className="text-(--dim)">@</span>
            <input
              value={a.handle}
              onChange={(e) => edit(i, { handle: e.target.value })}
              placeholder="handle"
              className="w-28 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 font-mono"
            />
            <input
              value={a.sketch}
              onChange={(e) => edit(i, { sketch: e.target.value })}
              placeholder="人设素描：这个号是谁、发什么、什么口吻——写具体"
              className="flex-1 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5"
            />
            <input
              value={a.language ?? ''}
              onChange={(e) => edit(i, { language: e.target.value || undefined })}
              placeholder="语言"
              title="语言码（zh/en/ja/ko…），留空=世界默认"
              className="w-14 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5"
            />
            <input
              value={(a.follows ?? []).join(', ')}
              onChange={(e) => {
                const follows = e.target.value.split(/[,，\s]+/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
                edit(i, { follows: follows.length ? follows : undefined });
              }}
              placeholder="关注名单"
              title="它一开始就关注谁（handle，逗号分隔）——如资讯号关注圈里所有大 V。开世界/同步时实体化成真实关注边，只补不删。"
              className="w-36 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 font-mono"
            />
            <select
              value={a.activity ?? ''}
              onChange={(e) => edit(i, { activity: (e.target.value || undefined) as AmbientActivity | undefined })}
              className="bg-(--panel) border border-(--border) rounded px-1 py-0.5 cursor-pointer"
            >
              {ACTIVITY_OPTIONS.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
            <button
              onClick={() => setDraft(rows.filter((_, j) => j !== i))}
              title="删除这条声明（已实体化的账号不回收）"
              className="px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer"
            >
              <i className="ri-delete-bin-line" />
            </button>
          </div>
        ))}
    </div>
  );
}

/** 人口册条目行：皮 + 记账 + 就地编辑（sketch/activity 经控制口）。 */
function EntryRow({ entry, backend, simOnline, onChanged }: { entry: AmbientEntryView; backend: string; simOnline: boolean; onChanged: () => void }) {
  const [sketch, setSketch] = useState(entry.sketch ?? '');
  const [openHistory, setOpenHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sketchDirty = sketch !== (entry.sketch ?? '');

  // 面板轮询刷新时同步外部改动（自己没在改时才跟随）。
  useEffect(() => {
    if (!sketchDirty) setSketch(entry.sketch ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.sketch]);

  async function push(body: { sketch?: string; activity?: AmbientActivity | null }): Promise<void> {
    setSaving(true);
    setErr(null);
    try {
      const r = await fetch(`${backend}/api/ambient/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: entry.userId, ...body }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(r.status === 503 ? '模拟器未运行' : j?.error ?? `backend ${r.status}`);
      }
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-3 py-2 border-b border-[#15171b]">
      <div className="flex items-center gap-1.5">
        <span className="font-semibold">{entry.displayName}</span>
        <span className="text-(--dim)">@{entry.handle}</span>
        {entry.anchor && <span className="px-1 rounded text-[10px] border border-(--blue) text-(--blue)">锚点</span>}
        {entry.language && <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">{entry.language}</span>}
        <select
          value={entry.activity ?? ''}
          disabled={!simOnline || saving}
          onChange={(e) => void push({ activity: (e.target.value || null) as AmbientActivity | null })}
          title={simOnline ? '活跃档：挑说话人时校验时段合理性' : '模拟器未运行'}
          className="bg-(--panel) border border-(--border) rounded px-1 py-0 text-[10px] cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >
          {ACTIVITY_OPTIONS.map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </select>
        {entry.pro.map((f) => (
          <span key={`p${f}`} className="px-1 rounded text-[10px] border border-(--green,#3ba55c) text-(--green,#3ba55c)">挺 {f}</span>
        ))}
        {entry.anti.map((f) => (
          <span key={`a${f}`} className="px-1 rounded text-[10px] border border-(--pink) text-(--pink)">踩 {f}</span>
        ))}
        {err && <span className="text-(--pink) text-[10px]">{err}</span>}
        <span className="ml-auto text-(--dim) tabular-nums">
          露脸 {entry.usedCount} 次{entry.lastUsedAtSim > 0 ? ` · 最近 ${formatSimTime(entry.lastUsedAtSim)}` : ''}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-1.5">
        <input
          value={sketch}
          disabled={!simOnline || saving}
          onChange={(e) => setSketch(e.target.value)}
          placeholder={simOnline ? '人设素描：这个号是谁、发什么、什么口吻（空着=待补写，首次被选进名单时由批量调用顺手补）' : '人设素描（模拟器未运行，暂不可改）'}
          className="flex-1 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 disabled:opacity-60"
        />
        <button
          onClick={() => void push({ sketch })}
          disabled={!simOnline || !sketchDirty || saving}
          className="px-1.5 py-0.5 rounded border border-(--blue) text-(--blue) cursor-pointer disabled:opacity-40 disabled:cursor-default"
        >
          {saving ? '写入中…' : '写入'}
        </button>
      </div>
      {entry.history.length > 0 && (
        <button onClick={() => setOpenHistory((v) => !v)} className="mt-1 text-(--dim) hover:text-(--blue) cursor-pointer">
          <i className={openHistory ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 最近发言（{entry.history.length}）
        </button>
      )}
      {openHistory && (
        <div className="mt-1 space-y-0.5">
          {entry.history.map((h, i) => (
            <div key={i} className="border border-(--border) rounded px-2 py-1 bg-(--panel) text-(--dim) whitespace-pre-wrap break-words">{h}</div>
          ))}
        </div>
      )}
    </div>
  );
}
