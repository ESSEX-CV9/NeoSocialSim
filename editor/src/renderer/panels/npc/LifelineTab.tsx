import { useEffect, useState } from 'react';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import type { ConcernEntry, LifeIntent, LifeLineEntry } from '@socialsim/shared';
import { api } from './ui.js';
import { btn, btnPrimary, Checkbox, input } from '../../ui.js';
import { formatSimTime } from '../trace-meta.js';
import { useActiveWorld } from '../../hooks/useActiveWorld.js';

/**
 * 生活线页（设计 docs/llm-layer/m5-context-assembly.md §7/§9）：她"现实里正在忙什么"。
 * 上半 = 作者基线 lifeline.yaml（初始生活线 + 剧情引导；文件为准，开世界灌库、仅该角色无运行态时生效）；
 * 下半 = 运行态（npc-state.db，由生活线推演维护）：查看进行中/归档条目与发帖意向，
 *        手改经模拟器控制口（单写者原则；模拟器不在跑时置灰提示），另有「手动推演一次」调试钮。
 */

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
      setMsg('已保存。开世界时导入；该角色已有运行数据则不覆盖。');
    } catch (e) {
      setMsg(`保存失败：${String(e)}`);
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
      if (res.status === 503) { setRunMsg('模拟器不在运行——运行态只能经模拟器写入；先启动模拟器，或改上方基线文件'); return; }
      const j = (await res.json()) as { ok?: boolean; error?: string };
      if (!j.ok) { setRunMsg(j.error ?? '写入失败'); return; }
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
    setRunMsg('推演中…（LLM 调用，几秒到几十秒）');
    try {
      const res = await api('/api/lifeline/run', 'POST', { handle });
      if (res.status === 503) { setRunMsg('模拟器不在跑'); return; }
      const j = (await res.json()) as { ok?: boolean; summary?: string; error?: string };
      setRunMsg(j.ok ? `推演完成：${j.summary ?? ''}` : `推演失败：${j.error ?? ''}`);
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
    <div className="p-3 space-y-4 text-xs">
      {/* 基线文件 */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-sm font-semibold">作者基线（lifeline.yaml）</span>
          <span className="text-(--dim)">初始生活线 + 剧情引导；开世界时导入，此后以下方运行态为准</span>
          <button className={`${btnPrimary} ml-auto`} disabled={busy || baseline === savedBaseline} onClick={() => void saveBaseline()}>
            <i className="ri-save-line" /> 保存
          </button>
          {!baseline && (
            <button className={btn} onClick={() => setBaseline(BASELINE_TEMPLATE)}>
              <i className="ri-file-add-line" /> 用模板起点
            </button>
          )}
        </div>
        <div className="border border-(--border) rounded-md bg-(--panel) overflow-auto max-h-64">
          <Editor
            value={baseline}
            onValueChange={setBaseline}
            highlight={highlightYaml}
            padding={10}
            textareaClassName="outline-none"
            style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, minHeight: 120 }}
          />
        </div>
        {msg && <p className="text-(--dim) mt-1">{msg}</p>}
      </section>

      {/* 运行态 */}
      <section>
        <div className="flex items-center gap-2 mb-1.5">
          <span className="text-sm font-semibold">运行态（推演维护）</span>
          <span className="text-(--dim)">进行中 {active.length} · 归档 {archived.length} · 待发计划 {pending.length}</span>
          <button className={`${btn} ml-auto`} disabled={busy} onClick={() => void runOnce()} title="立即让生活线推演跑一次（调试/验收用）">
            <i className="ri-play-line" /> 手动推演一次
          </button>
        </div>
        {runMsg && <p className="text-(--amber) mb-2">{runMsg}</p>}

        {active.length === 0 && <p className="text-(--dim)">还没有进行中的生活线（模拟器开世界时导入基线，或由首轮推演生成）。</p>}
        {active.map((l) => (
          <LineCard key={l.id} entry={l} onEdit={() => setEditing({ ...l })} />
        ))}

        {pending.length > 0 && (
          <div className="mt-2 border border-dashed border-(--blue) rounded-md p-2">
            <div className="text-(--blue) font-semibold mb-1"><i className="ri-alarm-line" /> 待发计划（角色自己排的）</div>
            {pending.map((i) => {
              // 显示生活线标题而非内部 latin id。
              const lineTitle = i.lineId ? [...active, ...archived].find((l) => l.id === i.lineId)?.title : undefined;
              return (
                <div key={i.id} className="text-(--dim)">· {formatSimTime(i.dueAt)}：{i.note}{lineTitle ? `（关于「${lineTitle}」）` : ''}</div>
              );
            })}
          </div>
        )}

        {archived.length > 0 && (
          <div className="mt-2">
            <button className="text-(--dim) hover:text-(--text) cursor-pointer" onClick={() => setShowArchived((v) => !v)}>
              <i className={showArchived ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 已完结 {archived.length} 条
            </button>
            {showArchived && archived.map((l) => <LineCard key={l.id} entry={l} />)}
          </div>
        )}
      </section>

      <ConcernsSection handle={handle} />

      {/* 手改运行态（就地小表单） */}
      {editing && (
        <section className="border border-(--blue) rounded-md p-2 space-y-2 bg-(--panel)">
          <div className="font-semibold text-(--blue)">手改「{editing.title}」（直接改运行态，不动作者基线）</div>
          <label className="block">
            <div className="text-(--dim) mb-0.5">标题</div>
            <input className={`${input} w-full`} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
          </label>
          <label className="block">
            <div className="text-(--dim) mb-0.5">现状叙述（写满）</div>
            <textarea
              className={`${input} w-full h-24 resize-y`}
              value={editing.status}
              onChange={(e) => setEditing({ ...editing, status: e.target.value })}
            />
          </label>
          <div className="flex items-center gap-3">
            <Checkbox
              checked={editing.visibility === 'private'}
              onChange={(v) => setEditing({ ...editing, visibility: v ? 'private' : 'public' })}
            >
              未公开的私事
            </Checkbox>
            {editing.visibility === 'private' && (
              <Checkbox checked={!!editing.affectsMood} onChange={(affectsMood) => setEditing({ ...editing, affectsMood })}>
                当前正影响角色的情绪表达
              </Checkbox>
            )}
            <Checkbox
              checked={!!editing.archived}
              onChange={(v) => {
                const { archivedAt: _drop, ...restEntry } = editing;
                setEditing(v ? { ...restEntry, archived: true, archivedAt: editing.updatedAt } : { ...restEntry, archived: false });
              }}
            >
              标记完结
            </Checkbox>
          </div>
          {editing.archived && (
            <label className="block">
              <div className="text-(--dim) mb-0.5">一行索引（归档后她记忆里这件事的样子）</div>
              <input
                className={`${input} w-full`}
                value={editing.archiveSummary ?? ''}
                onChange={(e) => setEditing({ ...editing, archiveSummary: e.target.value })}
              />
            </label>
          )}
          <div className="flex gap-2">
            <button className={btnPrimary} disabled={busy} onClick={() => void saveRuntime(editing)}>保存运行态</button>
            <button className={btn} onClick={() => setEditing(null)}>取消</button>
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
        setMsg(j.error ?? `保存失败 ${res.status}`);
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
    if (!e.target.trim() || !e.title.trim() || !e.text.trim()) { setMsg('关于谁 / 标题 / 叙述都要填'); return; }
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
        <span className="text-sm font-semibold">心事</span>
        <span className="text-(--dim)">她对具体某人惦记的事——剧情推演与你都能写；只喂生活线推演，由推演决定何时冒进她的日子</span>
        <button className={`${btn} ml-auto`} disabled={busy} onClick={startNew}>
          <i className="ri-add-line" /> 记一桩
        </button>
      </div>
      {msg && <p className="text-(--pink) mb-1.5">{msg}</p>}
      {open.length === 0 && !editing && <p className="text-(--dim)">现在没有惦记的事。</p>}
      {open.map((c) => (
        <div key={c.id} className="border border-(--border) rounded-md p-2 mb-1.5 bg-(--panel)">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{c.title}</span>
            <span className="text-(--dim) text-[10px] border border-(--border) rounded px-1">关于 {c.target}{c.targetHandle ? `（@${c.targetHandle}）` : ''}</span>
            <span className="text-(--dim) ml-auto">{formatSimTime(c.startedAt)} → {formatSimTime(c.updatedAt)}</span>
            <button className="text-(--blue) hover:underline cursor-pointer" onClick={() => setEditing({ entry: { ...c }, isNew: false })}>改</button>
            <button
              className="text-(--dim) hover:underline cursor-pointer"
              title="标记这桩事已了结（归档保留，不再进推演）"
              onClick={() => void putAll(concerns.map((x) => (x.id === c.id ? { ...x, status: 'closed' as const, updatedAt: world.currentSimMs || Date.now() } : x)))}
            >
              了结
            </button>
          </div>
          <p className="text-(--dim) mt-1 whitespace-pre-wrap leading-relaxed">{c.text}</p>
        </div>
      ))}
      {closed.length > 0 && (
        <div className="mt-1">
          <button className="text-(--dim) hover:text-(--text) cursor-pointer" onClick={() => setShowClosed((v) => !v)}>
            <i className={showClosed ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 已了结 {closed.length} 桩
          </button>
          {showClosed && closed.map((c) => (
            <div key={c.id} className="border border-(--border) rounded-md p-2 mb-1.5 bg-(--panel) opacity-70">
              <div className="flex items-center gap-2">
                <span className="font-semibold">{c.title}</span>
                <span className="text-(--dim) text-[10px]">关于 {c.target} · 已了结</span>
                <span className="text-(--dim) ml-auto">{formatSimTime(c.startedAt)} → {formatSimTime(c.updatedAt)}</span>
                <button className="text-(--pink) hover:underline cursor-pointer" onClick={() => void putAll(concerns.filter((x) => x.id !== c.id))}>删除</button>
              </div>
              <p className="text-(--dim) mt-1 whitespace-pre-wrap leading-relaxed">{c.text}</p>
            </div>
          ))}
        </div>
      )}
      {editing && (
        <div className="border border-(--blue) rounded-md p-2 space-y-2 bg-(--panel) mt-1.5">
          <div className="font-semibold text-(--blue)">{editing.isNew ? '记一桩心事' : `改「${editing.entry.title}」`}</div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <div className="text-(--dim) mb-0.5">关于谁（人名，可以是站外人物）</div>
              <input className={`${input} w-full`} value={editing.entry.target} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, target: e.target.value } })} />
            </label>
            <label className="block">
              <div className="text-(--dim) mb-0.5">站内账号（有则填 handle，可空）</div>
              <input className={`${input} w-full`} value={editing.entry.targetHandle ?? ''} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, targetHandle: e.target.value } })} spellCheck={false} />
            </label>
          </div>
          <label className="block">
            <div className="text-(--dim) mb-0.5">一句话标题</div>
            <input className={`${input} w-full`} value={editing.entry.title} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, title: e.target.value } })} />
          </label>
          <label className="block">
            <div className="text-(--dim) mb-0.5">叙述（写满：因为什么起的、她现在怎么想、悬着的是什么）</div>
            <textarea className={`${input} w-full h-20 resize-y`} value={editing.entry.text} onChange={(e) => setEditing({ ...editing, entry: { ...editing.entry, text: e.target.value } })} />
          </label>
          <div className="flex gap-2">
            <button className={btnPrimary} disabled={busy} onClick={save}>保存</button>
            <button className={btn} onClick={() => setEditing(null)}>取消</button>
            {!editing.isNew && (
              <button className={`${btn} ml-auto text-(--pink)`} disabled={busy} onClick={() => void putAll(concerns.filter((x) => x.id !== editing.entry.id))}>删除</button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function LineCard({ entry, onEdit }: { entry: LifeLineEntry; onEdit?: () => void }) {
  const priv = entry.visibility === 'private';
  return (
    <div className={`border rounded-md p-2 mb-1.5 ${entry.archived ? 'border-(--border) opacity-70' : priv ? 'border-[#7e6bd6]' : 'border-(--border)'} bg-(--panel)`}>
      <div className="flex items-center gap-2">
        <span className="font-semibold">{entry.title}</span>
        {priv && <span className="text-[#c9bef5] text-[10px] border border-[#7e6bd6] rounded px-1">未公开{entry.affectsMood ? ' · 正影响情绪' : ''}</span>}
        {entry.archived && <span className="text-(--dim) text-[10px]">已完结</span>}
        <span className="text-(--dim) ml-auto">{formatSimTime(entry.startedAt)} → {formatSimTime(entry.archived ? entry.archivedAt ?? entry.updatedAt : entry.updatedAt)}</span>
        {onEdit && (
          <button className="text-(--blue) hover:underline cursor-pointer" onClick={onEdit}>手改</button>
        )}
      </div>
      <p className="text-(--dim) mt-1 whitespace-pre-wrap leading-relaxed">{entry.archived ? entry.archiveSummary ?? entry.status : entry.status}</p>
      {entry.media?.length ? <p className="text-(--dim) mt-1">素材：{entry.media.map((m) => m.note ?? m.url ?? m.mediaId).join('、')}</p> : null}
    </div>
  );
}
