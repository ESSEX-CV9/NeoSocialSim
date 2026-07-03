import { useEffect, useState } from 'react';
import Editor from 'react-simple-code-editor';
import Prism from 'prismjs';
import 'prismjs/components/prism-yaml';
import type { LifeIntent, LifeLineEntry } from '@socialsim/shared';
import { api, btn, btnPrimary, input } from './ui.js';
import { formatSimTime } from '../trace-meta.js';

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
      setMsg('已保存（开世界时灌库；该角色已有运行态则不会覆盖）');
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
      if (res.status === 503) { setRunMsg('模拟器不在跑——运行态只能由模拟器落库；先启动模拟器，或改上方基线文件'); return; }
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
          <span className="text-(--dim)">初始生活线 + 剧情引导；开世界灌库，此后运行态以库为准</span>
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

        {active.length === 0 && <p className="text-(--dim)">还没有进行中的生活线（模拟器开世界灌基线，或推演首轮反推）。</p>}
        {active.map((l) => (
          <LineCard key={l.id} entry={l} onEdit={() => setEditing({ ...l })} />
        ))}

        {pending.length > 0 && (
          <div className="mt-2 border border-dashed border-(--blue) rounded-md p-2">
            <div className="text-(--blue) font-semibold mb-1"><i className="ri-alarm-line" /> 她排的待发计划</div>
            {pending.map((i) => (
              <div key={i.id} className="text-(--dim)">· {formatSimTime(i.dueAt)}：{i.note}{i.lineId ? `（关于 ${i.lineId}）` : ''}</div>
            ))}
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

      {/* 手改运行态（就地小表单） */}
      {editing && (
        <section className="border border-(--blue) rounded-md p-2 space-y-2 bg-(--panel)">
          <div className="font-semibold text-(--blue)">手改「{editing.title}」（GM 式直改运行态，不动作者基线）</div>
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
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={editing.visibility === 'private'}
                onChange={(e) => setEditing({ ...editing, visibility: e.target.checked ? 'private' : 'public' })}
              />
              未公开的私事
            </label>
            {editing.visibility === 'private' && (
              <label className="flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!editing.affectsMood}
                  onChange={(e) => setEditing({ ...editing, affectsMood: e.target.checked })}
                />
                当前正影响她的情绪表达
              </label>
            )}
            <label className="flex items-center gap-1 cursor-pointer">
              <input
                type="checkbox"
                checked={!!editing.archived}
                onChange={(e) => {
                  const { archivedAt: _drop, ...restEntry } = editing;
                  setEditing(e.target.checked ? { ...restEntry, archived: true, archivedAt: editing.updatedAt } : { ...restEntry, archived: false });
                }}
              />
              标记完结
            </label>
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
