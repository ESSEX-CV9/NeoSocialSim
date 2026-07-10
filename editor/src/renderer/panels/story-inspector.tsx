import { useEffect, useState } from 'react';
import type { LifeLineEntry, NarrativeEvent } from '@socialsim/shared';
import { setSelectedStory, type StorySelection } from '../state/selection.js';
import { formatSimTime } from './trace-meta.js';
import { btn, btnPrimary, Checkbox, input } from '../ui.js';

/**
 * 检视器的剧情视图：时间轴剧情维度点选的旁白/生活线/意向在这里显示并直接编辑（不弹窗）。
 * - 旁白事件：就地改标题/叙述/时间/波及角色，保存整表写回 narrative.yaml（与时间轴新增走同一端点）；
 * - 生活线：手改运行态，经模拟器控制口写 npc-state.db（单写者原则；模拟器不在跑给提示）——
 *   与「NPC 设计器 → 生活线」页签改的是同一份数据，两边天然同步；
 * - 发帖意向：角色自排的计划，只读展示。
 */

export function StoryInspector({ sel }: { sel: StorySelection }) {
  const x = sel.item;
  const pill =
    x.kind === 'narrative'
      ? { label: '旁白事件', color: 'var(--amber)' }
      : x.kind === 'intent'
        ? { label: '发帖计划', color: 'var(--blue)' }
        : x.kind === 'archived'
          ? { label: '生活线 · 已完结', color: '#9aa2ab' }
          : { label: '生活线', color: 'var(--blue)' };
  return (
    <div className="text-xs text-(--text) overflow-y-auto h-full">
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-(--border)">
        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md border" style={{ color: pill.color, borderColor: pill.color }}>
          {pill.label}
        </span>
        <b className="text-[13px] truncate">{x.label}</b>
        <span className="text-(--dim) shrink-0">{sel.laneName}</span>
        <button onClick={() => setSelectedStory(null)} className="ml-auto text-(--dim) hover:text-(--text) cursor-pointer" title="清除选中">
          <i className="ri-close-line" />
        </button>
      </div>
      {x.kind === 'narrative' && x.narrative && <NarrativeEditor ev={x.narrative} sel={sel} />}
      {(x.kind === 'line' || x.kind === 'archived') && x.entry && <LifelineEditor entry={x.entry} handle={x.lane} sel={sel} />}
      {x.kind === 'intent' && x.intent && (
        <div className="p-3 space-y-2">
          <p className="text-(--dim)">角色自排的待发计划 · 预计 {formatSimTime(x.intent.dueAt)}{x.lineTitle ? ` · 关于「${x.lineTitle}」` : ''}</p>
          <p className="whitespace-pre-wrap leading-relaxed">{x.intent.note}</p>
          <p className="text-(--dim)">到点会唤起该角色的发帖回合；是否发、怎么发由角色当场决定。</p>
        </div>
      )}
    </div>
  );
}

/** 旁白事件就地编辑：保存 = 读全表→替换本条→整文件写回（与时间轴对话框同一语义）。 */
function NarrativeEditor({ ev, sel }: { ev: NarrativeEvent; sel: StorySelection }) {
  const [title, setTitle] = useState(ev.title);
  const [text, setText] = useState(ev.text);
  const [startsAt, setStartsAt] = useState(formatSimTime(ev.startsAt));
  const [endsAt, setEndsAt] = useState(ev.endsAt !== undefined ? formatSimTime(ev.endsAt) : '');
  const [involves, setInvolves] = useState((ev.involves ?? []).join(', '));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const backend = window.editor.backendUrl;

  useEffect(() => {
    setTitle(ev.title);
    setText(ev.text);
    setStartsAt(formatSimTime(ev.startsAt));
    setEndsAt(ev.endsAt !== undefined ? formatSimTime(ev.endsAt) : '');
    setInvolves((ev.involves ?? []).join(', '));
    setMsg(null);
  }, [ev]);

  function parseT(s: string): number | null {
    const t = Date.parse(s.trim());
    return Number.isNaN(t) ? null : t;
  }

  async function putAll(events: NarrativeEvent[]): Promise<boolean> {
    const r = await fetch(`${backend}/api/narrative`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setMsg(j.error ?? `写旁白失败 ${r.status}`);
      return false;
    }
    return true;
  }

  async function fetchAll(): Promise<NarrativeEvent[]> {
    const r = await fetch(`${backend}/api/narrative`);
    const j = (await r.json()) as { events?: NarrativeEvent[] };
    return j.events ?? [];
  }

  async function save(): Promise<void> {
    const s = parseT(startsAt);
    if (!title.trim() || !text.trim()) { setMsg('标题 / 叙述都要填'); return; }
    if (s === null) { setMsg('开始时间格式不对（例 2026-07-10 20:00）'); return; }
    const e2 = endsAt.trim() ? parseT(endsAt) : null;
    if (endsAt.trim() && e2 === null) { setMsg('结束时间格式不对'); return; }
    const inv = involves.split(/[,，\s]+/).map((v) => v.trim().replace(/^@/, '')).filter(Boolean);
    const next: NarrativeEvent = {
      id: ev.id,
      title: title.trim(),
      text: text.trim(),
      startsAt: s,
      ...(e2 !== null ? { endsAt: e2 } : {}),
      ...(inv.length ? { involves: inv } : {}),
      ...(ev.source ? { source: ev.source } : {}), // 来源标记跟着走：作者编辑不改来源
    };
    setBusy(true);
    setMsg(null);
    try {
      const rest = (await fetchAll()).filter((e) => e.id !== ev.id);
      if (await putAll([...rest, next])) {
        setMsg('已保存');
        setSelectedStory({ ...sel, item: { ...sel.item, label: next.title, from: next.startsAt, to: next.endsAt ?? next.startsAt, narrative: next } });
      }
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const rest = (await fetchAll()).filter((e) => e.id !== ev.id);
      if (await putAll(rest)) setSelectedStory(null);
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-3 space-y-2">
      <p className="text-(--dim)">世界正在发生的事——角色不会直接读到原文，只会经生活线推演以自己的视角"听说"它。id <span className="font-mono">{ev.id}</span></p>
      <label className="block">
        <div className="text-(--dim) mb-0.5">标题</div>
        <input className={`${input} w-full`} value={title} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
      </label>
      <label className="block">
        <div className="text-(--dim) mb-0.5">叙述（写满：这件事是什么、进展如何、公众怎么议论）</div>
        <textarea className={`${input} w-full h-28 resize-y`} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <div className="text-(--dim) mb-0.5">进入公开阶段（此前对一切角色不可见）</div>
          <input className={`${input} w-full`} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} spellCheck={false} />
        </label>
        <label>
          <div className="text-(--dim) mb-0.5">事过境迁于（可空=一直有效）</div>
          <input className={`${input} w-full`} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} placeholder="2026-07-20 00:00" spellCheck={false} />
        </label>
      </div>
      <label className="block">
        <div className="text-(--dim) mb-0.5">波及哪些角色（handle，逗号分隔；空=全员可闻）</div>
        <input className={`${input} w-full`} value={involves} onChange={(e) => setInvolves(e.target.value)} placeholder="aeri_cos, kira_photo" spellCheck={false} />
      </label>
      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
          <i className="ri-save-line" /> 保存
        </button>
        <button className={`${btn} ml-auto border-(--pink) text-(--pink)`} disabled={busy} onClick={() => void remove()}>
          <i className="ri-delete-bin-line" /> 删除此事件
        </button>
      </div>
      {msg && <p className="text-(--dim)">{msg}</p>}
    </div>
  );
}

/** 生活线运行态手改：与「NPC 设计器 → 生活线」同一通路（PUT /api/lifeline/runtime → 模拟器控制口）。 */
function LifelineEditor({ entry, handle, sel }: { entry: LifeLineEntry; handle: string; sel: StorySelection }) {
  const [draft, setDraft] = useState<LifeLineEntry>({ ...entry });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const backend = window.editor.backendUrl;

  useEffect(() => {
    setDraft({ ...entry });
    setMsg(null);
  }, [entry]);

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/lifeline/runtime`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle, entry: draft }),
      });
      if (r.status === 503) { setMsg('模拟器不在运行——运行态只能经模拟器写入；先启动模拟器，或在 NPC 设计器改作者基线'); return; }
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) { setMsg(j.error ?? '写入失败'); return; }
      setMsg('已写入运行态');
      setSelectedStory({ ...sel, item: { ...sel.item, label: draft.title, entry: draft, kind: draft.archived ? 'archived' : 'line' } });
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-3 space-y-2">
      <p className="text-(--dim)">
        {draft.archived ? `已完结（${formatSimTime(draft.archivedAt ?? draft.updatedAt)}）` : '进行中'} · 自 {formatSimTime(entry.startedAt)} · 更新于 {formatSimTime(entry.updatedAt)}
        ——直接改运行态，不动作者基线
      </p>
      <label className="block">
        <div className="text-(--dim) mb-0.5">标题</div>
        <input className={`${input} w-full`} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label className="block">
        <div className="text-(--dim) mb-0.5">现状叙述（写满）</div>
        <textarea className={`${input} w-full h-24 resize-y`} value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} />
      </label>
      <div className="flex items-center gap-3 flex-wrap">
        <Checkbox checked={draft.visibility === 'private'} onChange={(v) => setDraft({ ...draft, visibility: v ? 'private' : 'public' })}>
          未公开的私事
        </Checkbox>
        {draft.visibility === 'private' && (
          <Checkbox checked={!!draft.affectsMood} onChange={(affectsMood) => setDraft({ ...draft, affectsMood })}>
            当前正影响角色的情绪表达
          </Checkbox>
        )}
        <Checkbox
          checked={!!draft.archived}
          onChange={(v) => {
            const { archivedAt: _drop, ...rest } = draft;
            setDraft(v ? { ...rest, archived: true, archivedAt: draft.updatedAt } : { ...rest, archived: false });
          }}
        >
          标记完结
        </Checkbox>
      </div>
      {draft.archived && (
        <label className="block">
          <div className="text-(--dim) mb-0.5">一行索引（归档后她记忆里这件事的样子）</div>
          <input className={`${input} w-full`} value={draft.archiveSummary ?? ''} onChange={(e) => setDraft({ ...draft, archiveSummary: e.target.value })} />
        </label>
      )}
      {entry.media?.length ? (
        <p className="text-(--dim)">关联素材：{entry.media.map((m) => m.note ?? m.url ?? m.mediaId).join('、')}</p>
      ) : null}
      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
          <i className="ri-save-line" /> 保存运行态
        </button>
        {msg && <span className="text-(--dim)">{msg}</span>}
      </div>
    </div>
  );
}
