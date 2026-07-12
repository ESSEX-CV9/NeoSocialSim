import { useEffect, useState } from 'react';
import { Button, Checkbox, Chip, IconButton, useI18n, type ChipTone } from '@socialsim/ui';
import type { LifeLineEntry, NarrativeEvent } from '@socialsim/shared';
import { setSelectedStory, type StorySelection } from '../state/selection.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 检视器的剧情视图：时间轴剧情维度点选的旁白/生活线/意向在这里显示并直接编辑（不弹窗）。
 * - 旁白事件：就地改标题/叙述/时间/波及角色，保存整表写回 narrative.yaml（与时间轴新增走同一端点）；
 * - 生活线：手改运行态，经模拟器控制口写 npc-state.db（单写者原则；模拟器不在跑给提示）——
 *   与「NPC 设计器 → 生活线」页签改的是同一份数据，两边天然同步；
 * - 发帖意向：角色自排的计划，只读展示。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据逻辑复用。
 */

/** 强调色胶囊（生活线/发帖计划）：Chip 无 accent 语气，用令牌任意值覆盖。 */
const accentChip = 'text-(--accent) border-transparent bg-[color-mix(in_oklab,var(--accent)_14%,transparent)]';

export function StoryInspector({ sel }: { sel: StorySelection }) {
  const { t } = useI18n();
  const x = sel.item;
  const pill: { key: string; tone: ChipTone; accent?: boolean } =
    x.kind === 'narrative'
      ? { key: 'inspector.story.pill.narrative', tone: 'warn' }
      : x.kind === 'intent'
        ? { key: 'inspector.story.pill.intent', tone: 'neutral', accent: true }
        : x.kind === 'archived'
          ? { key: 'inspector.story.pill.archived', tone: 'neutral' }
          : { key: 'inspector.story.pill.line', tone: 'neutral', accent: true };
  return (
    <div className="text-xs text-(--text) overflow-y-auto h-full">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <Chip tone={pill.tone} className={pill.accent ? accentChip : undefined}>{t(pill.key)}</Chip>
        <b className="text-[13px] truncate">{x.label}</b>
        <span className="text-(--text-dim) shrink-0">{sel.laneName}</span>
        <IconButton icon="ri-close-line" className="ml-auto" onClick={() => setSelectedStory(null)} title={t('inspector.clearSelection')} />
      </div>
      {x.kind === 'narrative' && x.narrative && <NarrativeEditor ev={x.narrative} sel={sel} />}
      {(x.kind === 'line' || x.kind === 'archived') && x.entry && <LifelineEditor entry={x.entry} handle={x.lane} sel={sel} />}
      {x.kind === 'intent' && x.intent && (
        <div className="p-3 space-y-2">
          <p className="text-(--text-dim)">
            {t('inspector.story.intent.due', { time: formatSimTime(x.intent.dueAt) })}
            {x.lineTitle ? t('inspector.story.intent.about', { title: x.lineTitle }) : ''}
          </p>
          <p className="whitespace-pre-wrap leading-relaxed">{x.intent.note}</p>
          <p className="text-(--text-dim)">{t('inspector.story.intent.footer')}</p>
        </div>
      )}
    </div>
  );
}

/** 旁白事件就地编辑：保存 = 读全表→替换本条→整文件写回（与时间轴对话框同一语义）。 */
function NarrativeEditor({ ev, sel }: { ev: NarrativeEvent; sel: StorySelection }) {
  const { t } = useI18n();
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
    const t2 = Date.parse(s.trim());
    return Number.isNaN(t2) ? null : t2;
  }

  async function putAll(events: NarrativeEvent[]): Promise<boolean> {
    const r = await fetch(`${backend}/api/narrative`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      setMsg(j.error ?? t('inspector.story.narrative.err.writeFail', { status: r.status }));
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
    if (!title.trim() || !text.trim()) { setMsg(t('inspector.story.narrative.err.required')); return; }
    if (s === null) { setMsg(t('inspector.story.narrative.err.startFormat')); return; }
    const e2 = endsAt.trim() ? parseT(endsAt) : null;
    if (endsAt.trim() && e2 === null) { setMsg(t('inspector.story.narrative.err.endFormat')); return; }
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
        setMsg(t('inspector.saved'));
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
      <p className="text-(--text-dim)">{t('inspector.story.narrative.intro')} id <span className="font-mono">{ev.id}</span></p>
      <label className="block">
        <div className="text-(--text-dim) mb-0.5">{t('inspector.story.field.title')}</div>
        <input className="ui-input w-full" value={title} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
      </label>
      <label className="block">
        <div className="text-(--text-dim) mb-0.5">{t('inspector.story.narrative.textLabel')}</div>
        <textarea className="ui-input w-full h-28 resize-y" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <div className="text-(--text-dim) mb-0.5">{t('inspector.story.narrative.startsLabel')}</div>
          <input className="ui-input w-full" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} spellCheck={false} />
        </label>
        <label>
          <div className="text-(--text-dim) mb-0.5">{t('inspector.story.narrative.endsLabel')}</div>
          <input className="ui-input w-full" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} placeholder="2026-07-20 00:00" spellCheck={false} />
        </label>
      </div>
      <label className="block">
        <div className="text-(--text-dim) mb-0.5">{t('inspector.story.narrative.involvesLabel')}</div>
        <input className="ui-input w-full" value={involves} onChange={(e) => setInvolves(e.target.value)} placeholder="aeri_cos, kira_photo" spellCheck={false} />
      </label>
      <div className="flex items-center gap-2 pt-1">
        <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>
          {t('inspector.save')}
        </Button>
        <Button variant="danger" size="sm" icon="ri-delete-bin-line" className="ml-auto" disabled={busy} onClick={() => void remove()}>
          {t('inspector.story.narrative.delete')}
        </Button>
      </div>
      {msg && <p className="text-(--text-dim)">{msg}</p>}
    </div>
  );
}

/** 生活线运行态手改：与「NPC 设计器 → 生活线」同一通路（PUT /api/lifeline/runtime → 模拟器控制口）。 */
function LifelineEditor({ entry, handle, sel }: { entry: LifeLineEntry; handle: string; sel: StorySelection }) {
  const { t } = useI18n();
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
      if (r.status === 503) { setMsg(t('inspector.story.life.err.simDown')); return; }
      const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!j.ok) { setMsg(j.error ?? t('inspector.story.life.err.writeFail')); return; }
      setMsg(t('inspector.story.life.savedRuntime'));
      setSelectedStory({ ...sel, item: { ...sel.item, label: draft.title, entry: draft, kind: draft.archived ? 'archived' : 'line' } });
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  const head = draft.archived
    ? t('inspector.story.life.closed', { time: formatSimTime(draft.archivedAt ?? draft.updatedAt) })
    : t('inspector.story.life.ongoing');

  return (
    <div className="p-3 space-y-2">
      <p className="text-(--text-dim)">
        {t('inspector.story.life.meta', { head, started: formatSimTime(entry.startedAt), updated: formatSimTime(entry.updatedAt) })}
      </p>
      <label className="block">
        <div className="text-(--text-dim) mb-0.5">{t('inspector.story.field.title')}</div>
        <input className="ui-input w-full" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      </label>
      <label className="block">
        <div className="text-(--text-dim) mb-0.5">{t('inspector.story.life.statusLabel')}</div>
        <textarea className="ui-input w-full h-24 resize-y" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })} />
      </label>
      <div className="flex items-center gap-3 flex-wrap">
        <Checkbox checked={draft.visibility === 'private'} onChange={(v) => setDraft({ ...draft, visibility: v ? 'private' : 'public' })}>
          {t('inspector.story.life.private')}
        </Checkbox>
        {draft.visibility === 'private' && (
          <Checkbox checked={!!draft.affectsMood} onChange={(affectsMood) => setDraft({ ...draft, affectsMood })}>
            {t('inspector.story.life.affectsMood')}
          </Checkbox>
        )}
        <Checkbox
          checked={!!draft.archived}
          onChange={(v) => {
            const { archivedAt: _drop, ...rest } = draft;
            setDraft(v ? { ...rest, archived: true, archivedAt: draft.updatedAt } : { ...rest, archived: false });
          }}
        >
          {t('inspector.story.life.markClosed')}
        </Checkbox>
      </div>
      {draft.archived && (
        <label className="block">
          <div className="text-(--text-dim) mb-0.5">{t('inspector.story.life.summaryLabel')}</div>
          <input className="ui-input w-full" value={draft.archiveSummary ?? ''} onChange={(e) => setDraft({ ...draft, archiveSummary: e.target.value })} />
        </label>
      )}
      {entry.media?.length ? (
        <p className="text-(--text-dim)">{t('inspector.story.life.media', { list: entry.media.map((m) => m.note ?? m.url ?? m.mediaId).join('、') })}</p>
      ) : null}
      <div className="flex items-center gap-2 pt-1">
        <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>
          {t('inspector.story.life.saveRuntime')}
        </Button>
        {msg && <span className="text-(--text-dim)">{msg}</span>}
      </div>
    </div>
  );
}
