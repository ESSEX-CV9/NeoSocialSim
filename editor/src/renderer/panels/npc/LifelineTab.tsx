import { useEffect, useState } from 'react';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import type { ConcernEntry, LifeIntent, LifeLineEntry } from '@socialsim/shared';
import { Button, Checkbox, useI18n } from '@socialsim/ui';
import { api } from './ui.js';
import { infoOn } from '../../state/info-store.js';
import { formatSimTime } from '../trace-meta.js';
import { useActiveWorld } from '../../hooks/useActiveWorld.js';

/**
 * 生活线页（设计 docs/llm-layer/m5-context-assembly.md §7/§9）：她"现实里正在忙什么"。
 * 上半 = 作者基线 lifeline.yaml（初始生活线 + 剧情引导；文件为准，开世界灌库、仅该角色无运行态时生效）；
 * 下半 = 运行态（npc-state.db，由生活线推演维护）：查看进行中/归档条目与发帖意向，
 *        手改经模拟器控制口（单写者原则；模拟器不在跑时置灰提示），另有「手动推演一次」调试钮。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；生活线/意向/心事逻辑复用。
 */

// 文档模板（写入 lifeline.yaml 的内容，非界面 chrome，故不做 i18n）。
const BASELINE_TEMPLATE = `guidance: |
  作者的剧情引导（推演的走向须符合它）。例：月底有 CP 展，这个月主线是备展。
lines:
  - id: example
    title: 一句话指认这件事
    status: |
      写满的现状叙述：进展到哪、她的感受、接下来预期。
    startedAt: 2026-07-01 20:00
    visibility: public   # public=会进她的发帖状态；private=只有相关时才隐约影响
`;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function highlightYaml(code: string): string {
  const grammar = Prism.languages.yaml;
  if (!grammar) return escapeHtml(code);
  try {
    return Prism.highlight(code, grammar, 'yaml');
  } catch {
    return escapeHtml(code);
  }
}

export function LifelineTab({ handle, userId }: { handle: string; userId: number }) {
  const { t } = useI18n();
  // ---- 基线文件 ----
  const [baseline, setBaseline] = useState('');
  const [savedBaseline, setSavedBaseline] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  // ---- 运行态 ----
  const [lines, setLines] = useState<LifeLineEntry[]>([]);
  const [intents, setIntents] = useState<LifeIntent[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<LifeLineEntry | null>(null);
  const [runMsg, setRunMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadAll(): Promise<void> {
    try {
      const d = (await (await api(`/api/npc-doc/${encodeURIComponent(handle)}/lifeline`, 'GET')).json()) as { content?: string };
      setBaseline(d.content ?? '');
      setSavedBaseline(d.content ?? '');
    } catch { /* 后端不可达时下方提示 */ }
    try {
      const l = (await (await api('/api/lifelines?includeArchived=1', 'GET')).json()) as { lines?: Array<{ userId: string; entry: LifeLineEntry }> };
      setLines((l.lines ?? []).filter((x) => x.userId === String(userId)).map((x) => x.entry));
      const i = (await (await api('/api/life-intents?status=all', 'GET')).json()) as { intents?: Array<{ userId: string; intent: LifeIntent }> };
      setIntents((i.intents ?? []).filter((x) => x.userId === String(userId)).map((x) => x.intent));
    } catch { /* 同上 */ }
  }
  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle]);

  async function saveBaseline(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api(`/api/npc-doc/${encodeURIComponent(handle)}/lifeline`, 'PUT', { content: baseline });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSavedBaseline(baseline);
      setMsg(t('npc.lifeline.baseline.saved'));
    } catch (e) {
      setMsg(t('npc.lifeline.saveFail', { e: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  /** 手改运行态：经模拟器控制口（模拟器不在跑返回 503，提示改基线）。 */
  async function saveRuntime(entry: LifeLineEntry): Promise<void> {
    setBusy(true);
    setRunMsg(null);
    try {
      const res = await api('/api/lifeline/runtime', 'PUT', { handle, entry });
      if (res.status === 503) { setRunMsg(t('npc.lifeline.runtime.simOffline')); return; }
      const j = (await res.json()) as { ok?: boolean; error?: string };
      if (!j.ok) { setRunMsg(j.error ?? t('npc.lifeline.runtime.writeFail')); return; }
      setEditing(null);
      await loadAll();
    } catch (e) {
      setRunMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runOnce(): Promise<void> {
    setBusy(true);
    setRunMsg(t('npc.lifeline.run.running'));
    try {
      const res = await api('/api/lifeline/run', 'POST', { handle });
      if (res.status === 503) { setRunMsg(t('npc.lifeline.run.simOffline')); return; }
      const j = (await res.json()) as { ok?: boolean; summary?: string; error?: string };
      setRunMsg(j.ok ? t('npc.lifeline.run.done', { summary: j.summary ?? '' }) : t('npc.lifeline.run.fail', { error: j.error ?? '' }));
      await loadAll();
    } catch (e) {
      setRunMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  const active = lines.filter((l) => !l.archived);
  const archived = lines.filter((l) => l.archived);
  const pending = intents.filter((i) => i.status === 'pending');

  return (
    <div className="p-3 space-y-4 text-xs text-(--text)">
      {/* 基线文件 */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-sm font-semibold">{t('npc.lifeline.baseline.title')}</span>
          <span className="text-(--text-dim)">{t('npc.lifeline.baseline.desc')}</span>
          <Button variant="primary" size="sm" icon="ri-save-line" className="ml-auto" disabled={busy || baseline === savedBaseline} onClick={() => void saveBaseline()}>
            {t('npc.lifeline.save')}
          </Button>
          {!baseline && (
            <Button size="sm" icon="ri-file-add-line" onClick={() => setBaseline(BASELINE_TEMPLATE)}>
              {t('npc.lifeline.useTemplate')}
            </Button>
          )}
        </div>
        <div className="border border-(--border) rounded-md bg-(--surface) overflow-auto max-h-64">
          <Editor
            value={baseline}
            onValueChange={setBaseline}
            highlight={highlightYaml}
            padding={10}
            textareaClassName="outline-none"
            style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, minHeight: 120 }}
          />
        </div>
        {msg && <p className="text-(--text-dim) mt-1">{msg}</p>}
      </section>

      {/* 运行态 */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-sm font-semibold">{t('npc.lifeline.runtime.title')}</span>
          <span className="text-(--text-dim)">{t('npc.lifeline.runtime.counts', { active: active.length, archived: archived.length, pending: pending.length })}</span>
          <Button size="sm" icon="ri-play-line" className="ml-auto" disabled={busy} onClick={() => void runOnce()} {...infoOn(t('npc.lifeline.runOnce.info'))}>
            {t('npc.lifeline.runOnce')}
          </Button>
        </div>
        {runMsg && <p className="text-(--warn) mb-2">{runMsg}</p>}

        {active.length === 0 && <p className="text-(--text-dim)">{t('npc.lifeline.runtime.empty')}</p>}
        {active.map((l) => (
          <LineCard key={l.id} entry={l} onEdit={() => setEditing({ ...l })} />
        ))}

        {pending.length > 0 && (
          <div className="mt-2 border border-dashed border-(--accent) rounded-md p-2">
            <div className="text-(--accent) font-semibold mb-1"><i className="ri-alarm-line" /> {t('npc.lifeline.pending.title')}</div>
            {pending.map((i) => {
              // 显示生活线标题而非内部 latin id。
              const lineTitle = i.lineId ? [...active, ...archived].find((l) => l.id === i.lineId)?.title : undefined;
              return (
                <div key={i.id} className="text-(--text-dim)">{t('npc.lifeline.pending.item', { time: formatSimTime(i.dueAt), note: i.note })}{lineTitle ? t('npc.lifeline.pending.about', { title: lineTitle }) : ''}</div>
              );
            })}
          </div>
        )}

        {archived.length > 0 && (
          <div className="mt-2">
            <button className="text-(--text-dim) hover:text-(--text) cursor-pointer" onClick={() => setShowArchived((v) => !v)}>
              <i className={showArchived ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('npc.lifeline.archivedToggle', { n: archived.length })}
            </button>
            {showArchived && archived.map((l) => <LineCard key={l.id} entry={l} />)}
          </div>
        )}
      </section>

      <ConcernsSection handle={handle} />

      {/* 手改运行态（就地小表单） */}
      {editing && (
        <section className="border border-(--accent) rounded-md p-2 space-y-2 bg-(--surface)">
          <div className="font-semibold text-(--accent)">{t('npc.lifeline.editRuntime.title', { title: editing.title })}</div>
          <label className="block">
            <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.field.title')}</div>
            <input className="ui-input w-full" value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
          </label>
          <label className="block">
            <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.field.status')}</div>
            <textarea
              className="ui-input w-full h-24 resize-y"
              value={editing.status}
              onChange={(e) => setEditing({ ...editing, status: e.target.value })}
            />
          </label>
          <div className="flex items-center gap-3">
            <Checkbox
              checked={editing.visibility === 'private'}
              onChange={(v) => setEditing({ ...editing, visibility: v ? 'private' : 'public' })}
            >
              {t('npc.lifeline.field.private')}
            </Checkbox>
            {editing.visibility === 'private' && (
              <Checkbox checked={!!editing.affectsMood} onChange={(affectsMood) => setEditing({ ...editing, affectsMood })}>
                {t('npc.lifeline.field.affectsMood')}
              </Checkbox>
            )}
            <Checkbox
              checked={!!editing.archived}
              onChange={(v) => {
                const { archivedAt: _drop, ...restEntry } = editing;
                setEditing(v ? { ...restEntry, archived: true, archivedAt: editing.updatedAt } : { ...restEntry, archived: false });
              }}
            >
              {t('npc.lifeline.field.archive')}
            </Checkbox>
          </div>
          {editing.archived && (
            <label className="block">
              <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.field.archiveSummary')}</div>
              <input
                className="ui-input w-full"
                value={editing.archiveSummary ?? ''}
                onChange={(e) => setEditing({ ...editing, archiveSummary: e.target.value })}
              />
            </label>
          )}
          <div className="flex gap-2">
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void saveRuntime(editing)}>{t('npc.lifeline.editRuntime.save')}</Button>
            <Button size="sm" onClick={() => setEditing(null)}>{t('npc.lifeline.cancel')}</Button>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * 心事档案区（设计 docs/llm-layer/m5-story-agent.md §7）：她对具体某人惦记的事（concerns.yaml，文件即数据、
 * 不经模拟器）。写者=剧情推演与作者；只喂生活线推演，由推演决定何时长进她的日子。
 */
function ConcernsSection({ handle }: { handle: string }) {
  const { t } = useI18n();
  const world = useActiveWorld();
  const [concerns, setConcerns] = useState<ConcernEntry[]>([]);
  const [editing, setEditing] = useState<{ entry: ConcernEntry; isNew: boolean } | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(): Promise<void> {
    try {
      const d = (await (await api(`/api/npc-concerns/${encodeURIComponent(handle)}`, 'GET')).json()) as { concerns?: ConcernEntry[] };
      setConcerns(d.concerns ?? []);
    } catch { /* 后端不可达时区块留空 */ }
  }
  useEffect(() => {
    setEditing(null);
    setMsg(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle]);

  async function putAll(next: ConcernEntry[]): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const res = await api(`/api/npc-concerns/${encodeURIComponent(handle)}`, 'PUT', { concerns: next });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(j.error ?? t('npc.lifeline.concerns.saveFail', { status: res.status }));
        return;
      }
      setEditing(null);
      await load();
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  }

  function startNew(): void {
    const now = world.currentSimMs || Date.now();
    setEditing({ isNew: true, entry: { id: '', target: '', title: '', text: '', startedAt: now, updatedAt: now, status: 'open' } });
  }

  function save(): void {
    if (!editing) return;
    const e = editing.entry;
    if (!e.target.trim() || !e.title.trim() || !e.text.trim()) { setMsg(t('npc.lifeline.concerns.validate')); return; }
    const now = world.currentSimMs || Date.now();
    let id = e.id.trim() || e.title.trim();
    if (editing.isNew) for (let n = 2; concerns.some((c) => c.id === id); n++) id = `${e.title.trim()}-${n}`;
    const next: ConcernEntry = {
      ...e,
      id,
      target: e.target.trim(),
      ...(e.targetHandle?.trim() ? { targetHandle: e.targetHandle.trim().replace(/^@/, '') } : {}),
      title: e.title.trim(),
      text: e.text.trim(),
      updatedAt: now,
    };
    if (next.targetHandle === undefined) delete (next as Partial<ConcernEntry>).targetHandle;
    void putAll([...concerns.filter((c) => c.id !== id), next]);
  }

  const open = concerns.filter((c) => c.status === 'open');
  const closed = concerns.filter((c) => c.status === 'closed');

  return (
    <section>
      <div className="flex items-center gap-2 mb-1.5">
        <span className="text-sm font-semibold">{t('npc.lifeline.concerns.title')}</span>
        <span className="text-(--text-dim)">{t('npc.lifeline.concerns.desc')}</span>
        <Button size="sm" icon="ri-add-line" className="ml-auto" disabled={busy} onClick={startNew}>
          {t('npc.lifeline.concerns.add')}
        </Button>
      </div>
      {msg && <p className="text-(--crit) mb-1.5">{msg}</p>}
      {open.length === 0 && !editing && <p className="text-(--text-dim)">{t('npc.lifeline.concerns.empty')}</p>}
      {open.map((c) => (
        <div key={c.id} className="border border-(--border) rounded-md p-2 mb-1.5 bg-(--surface)">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{c.title}</span>
            <span className="text-(--text-dim) text-[10px] border border-(--border) rounded px-1">{t('npc.lifeline.concerns.about', { target: c.target })}{c.targetHandle ? `（@${c.targetHandle}）` : ''}</span>
            <span className="text-(--text-dim) ml-auto">{formatSimTime(c.startedAt)} → {formatSimTime(c.updatedAt)}</span>
            <button className="text-(--accent) hover:underline cursor-pointer" onClick={() => setEditing({ entry: { ...c }, isNew: false })}>{t('npc.lifeline.concerns.editBtn')}</button>
            <button
              className="text-(--text-dim) hover:underline cursor-pointer"
              {...infoOn(t('npc.lifeline.concerns.close.info'))}
              onClick={() => void putAll(concerns.map((x) => (x.id === c.id ? { ...x, status: 'closed' as const, updatedAt: world.currentSimMs || Date.now() } : x)))}
            >
              {t('npc.lifeline.concerns.close')}
            </button>
          </div>
          <p className="text-(--text-dim) mt-1 whitespace-pre-wrap leading-relaxed">{c.text}</p>
        </div>
      ))}
      {closed.length > 0 && (
        <div className="mt-1">
          <button className="text-(--text-dim) hover:text-(--text) cursor-pointer" onClick={() => setShowClosed((v) => !v)}>
            <i className={showClosed ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('npc.lifeline.concerns.closedToggle', { n: closed.length })}
          </button>
          {showClosed && closed.map((c) => (
            <div key={c.id} className="border border-(--border) rounded-md p-2 mb-1.5 bg-(--surface) opacity-70">
              <div className="flex items-center gap-2">
                <span className="font-semibold">{c.title}</span>
                <span className="text-(--text-dim) text-[10px]">{t('npc.lifeline.concerns.aboutClosed', { target: c.target })}</span>
                <span className="text-(--text-dim) ml-auto">{formatSimTime(c.startedAt)} → {formatSimTime(c.updatedAt)}</span>
                <button className="text-(--crit) hover:underline cursor-pointer" onClick={() => void putAll(concerns.filter((x) => x.id !== c.id))}>{t('npc.lifeline.delete')}</button>
              </div>
              <p className="text-(--text-dim) mt-1 whitespace-pre-wrap leading-relaxed">{c.text}</p>
            </div>
          ))}
        </div>
      )}
      {editing && (
        <div className="border border-(--accent) rounded-md p-2 space-y-2 bg-(--surface) mt-1.5">
          <div className="font-semibold text-(--accent)">{editing.isNew ? t('npc.lifeline.concerns.newTitle') : t('npc.lifeline.concerns.editTitle', { title: editing.entry.title })}</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.concerns.field.target')}</div>
              <input className="ui-input w-full" value={editing.entry.target} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, target: e.target.value } })} />
            </label>
            <label className="block">
              <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.concerns.field.handle')}</div>
              <input className="ui-input w-full" value={editing.entry.targetHandle ?? ''} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, targetHandle: e.target.value } })} spellCheck={false} />
            </label>
          </div>
          <label className="block">
            <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.concerns.field.title')}</div>
            <input className="ui-input w-full" value={editing.entry.title} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, title: e.target.value } })} />
          </label>
          <label className="block">
            <div className="text-(--text-dim) mb-0.5">{t('npc.lifeline.concerns.field.text')}</div>
            <textarea className="ui-input w-full h-20 resize-y" value={editing.entry.text} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, text: e.target.value } })} />
          </label>
          <div className="flex gap-2">
            <Button variant="primary" size="sm" disabled={busy} onClick={save}>{t('npc.lifeline.save')}</Button>
            <Button size="sm" onClick={() => setEditing(null)}>{t('npc.lifeline.cancel')}</Button>
            {!editing.isNew && (
              <Button variant="danger" size="sm" className="ml-auto" disabled={busy} onClick={() => void putAll(concerns.filter((x) => x.id !== editing.entry.id))}>{t('npc.lifeline.delete')}</Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function LineCard({ entry, onEdit }: { entry: LifeLineEntry; onEdit?: () => void }) {
  const { t } = useI18n();
  const priv = entry.visibility === 'private';
  return (
    <div className={`border rounded-md p-2 mb-1.5 ${entry.archived ? 'border-(--border) opacity-70' : priv ? 'border-(--accent-2)' : 'border-(--border)'} bg-(--surface)`}>
      <div className="flex items-center gap-2">
        <span className="font-semibold">{entry.title}</span>
        {priv && <span className="text-(--accent-2) text-[10px] border border-(--accent-2) rounded px-1">{t('npc.lifeline.card.private')}{entry.affectsMood ? t('npc.lifeline.card.affectsMoodSuffix') : ''}</span>}
        {entry.archived && <span className="text-(--text-dim) text-[10px]">{t('npc.lifeline.card.archived')}</span>}
        <span className="text-(--text-dim) ml-auto">{formatSimTime(entry.startedAt)} → {formatSimTime(entry.archived ? entry.archivedAt ?? entry.updatedAt : entry.updatedAt)}</span>
        {onEdit && (
          <button className="text-(--accent) hover:underline cursor-pointer" onClick={onEdit}>{t('npc.lifeline.card.editBtn')}</button>
        )}
      </div>
      <p className="text-(--text-dim) mt-1 whitespace-pre-wrap leading-relaxed">{entry.archived ? entry.archiveSummary ?? entry.status : entry.status}</p>
      {entry.media?.length ? <p className="text-(--text-dim) mt-1">{t('npc.lifeline.card.media', { list: entry.media.map((m) => m.note ?? m.url ?? m.mediaId).join('、') })}</p> : null}
    </div>
  );
}
