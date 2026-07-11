import { useEffect, useState } from 'react';
import type { PanelProps } from './types.js';
import type { HistoryCommitResponse, HistoryDraftPost, HistoryDraftResponse, HistoryDraftThread, InventoryStance } from '@socialsim/shared';
import { infoOn } from '../state/info-store.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 铺历史面板（剩余功能清单 #30）：开新世界给时间线填过去的帖子。
 * 选话题 + 时间段 + 每话题条数 → 「生成草稿」经模拟器批量写手按话题产一批草稿（不入库）→
 * 逐条改正文/改时刻/划掉 → 「全部入库」以回溯时间戳真发出（现造说话人此时才建号）。
 * 生成与发布都在模拟器侧（人口/话题/大模型在那儿），本面板经编辑器后端代理控制口；模拟器没起返回 503。
 */

const STANCE_ZH: Record<InventoryStance, string> = { attack: '攻击', mock: '嘲讽', support: '支持', earnest: '认真讨论', neutral: '中立' };
const DAY_MS = 86_400_000;
const inputCls = 'bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 text-xs';
const btnCls = 'px-2 py-1 rounded border border-(--border) cursor-pointer text-xs disabled:opacity-40 disabled:cursor-default';

/** 解析 "YYYY-MM-DD HH:MM[:SS]" → 模拟时间 ms（本地分量，与 formatSimTime 往返一致）；非法返回 null。 */
function parseSimTime(s: string): number | null {
  const m = s.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? '0')).getTime();
  return Number.isFinite(t) ? t : null;
}

type PostRow = HistoryDraftPost & { keep: boolean; timeStr: string };
type ThreadRow = HistoryDraftThread & { keep: boolean; timeStr: string };

/** 楼层缩进深度（顺父链数到根）。 */
function depthOf(nodes: HistoryDraftThread['nodes'], idx: number): number {
  let d = 0;
  let p = nodes[idx]?.parent ?? -1;
  while (p >= 0 && d < 12) { d++; p = nodes[p]?.parent ?? -1; }
  return d;
}

export function HistoryBackfillPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [topics, setTopics] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [fromStr, setFromStr] = useState('');
  const [toStr, setToStr] = useState('');
  const [perTopic, setPerTopic] = useState(8);
  const [includePackages, setIncludePackages] = useState(true);

  const [posts, setPosts] = useState<PostRow[]>([]);
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [drafted, setDrafted] = useState(false);

  const [busy, setBusy] = useState<'draft' | 'commit' | null>(null);
  const [result, setResult] = useState<HistoryCommitResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // 载话题名（长期 + 一时）+ 默认时间段（近 90 天，以世界当前模拟时间为准）。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [r1, r2, rw] = await Promise.all([
          fetch(`${backend}/api/topics/dossiers`),
          fetch(`${backend}/api/topics/active`),
          fetch(`${backend}/api/worlds/active`),
        ]);
        const d = r1.ok ? ((await r1.json()) as { topics?: Array<{ name: string }> }) : { topics: [] };
        const a = r2.ok ? ((await r2.json()) as { topics?: Array<{ title: string }> }) : { topics: [] };
        const names = new Set<string>();
        (d.topics ?? []).forEach((t) => names.add(t.name));
        (a.topics ?? []).forEach((t) => names.add(t.title));
        const w = rw.ok ? ((await rw.json()) as { simTimeMs?: number }) : {};
        const now = w.simTimeMs ?? Date.now();
        if (!alive) return;
        setTopics([...names].sort((x, y) => x.localeCompare(y)));
        setFromStr(formatSimTime(now - 90 * DAY_MS));
        setToStr(formatSimTime(now));
      } catch (e) {
        if (alive) setErr(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => { alive = false; };
  }, [backend]);

  const from = parseSimTime(fromStr);
  const to = parseSimTime(toStr);
  const rangeValid = from != null && to != null && to > from;
  const canDraft = selected.size > 0 && rangeValid && perTopic >= 1 && !busy;
  const keptCount = posts.filter((p) => p.keep).length + threads.filter((t) => t.keep).length;

  function toggleTopic(name: string): void {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function generate(): Promise<void> {
    if (!canDraft || from == null || to == null) return;
    setBusy('draft'); setErr(null); setResult(null);
    try {
      const res = await fetch(`${backend}/api/history/draft`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topics: [...selected], fromSim: from, toSim: to, postsPerTopic: perTopic, includePackages }),
      });
      const r = (await res.json()) as HistoryDraftResponse & { error?: string };
      if (!res.ok || !r.ok) { setErr(r.error ?? `后端 ${res.status}`); return; }
      setPosts((r.posts ?? []).map((p) => ({ ...p, keep: true, timeStr: formatSimTime(p.atSim) })));
      setThreads((r.threads ?? []).map((t) => ({ ...t, keep: true, timeStr: formatSimTime(t.atSim) })));
      setNotes(r.notes ?? []);
      setDrafted(true);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally { setBusy(null); }
  }

  async function commit(): Promise<void> {
    if (!keptCount || busy) return;
    setBusy('commit'); setErr(null);
    try {
      const outPosts = posts.filter((p) => p.keep).map(({ keep, timeStr, ...p }) => ({ ...p, atSim: parseSimTime(timeStr) ?? p.atSim }));
      const outThreads = threads.filter((t) => t.keep).map(({ keep, timeStr, ...t }) => ({ ...t, atSim: parseSimTime(timeStr) ?? t.atSim }));
      const res = await fetch(`${backend}/api/history/commit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ posts: outPosts, threads: outThreads }),
      });
      const r = (await res.json()) as HistoryCommitResponse & { error?: string };
      if (!res.ok || !r.ok) { setErr(r.error ?? `后端 ${res.status}`); return; }
      setResult(r);
      setPosts([]); setThreads([]); setNotes([]); setDrafted(false);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally { setBusy(null); }
  }

  function editPost(id: string, patch: Partial<PostRow>): void {
    setPosts((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  }
  function editThread(id: string, patch: Partial<ThreadRow>): void {
    setThreads((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }
  function editNodeText(tid: string, idx: number, text: string): void {
    setThreads((prev) => prev.map((t) => (t.id === tid ? { ...t, nodes: t.nodes.map((n, i) => (i === idx ? { ...n, text } : n)) } : t)));
  }

  return (
    <div className="h-full flex flex-col text-xs text-(--fg)">
      {/* 设置区 */}
      <div className="p-2 border-b border-(--border) flex flex-col gap-2 shrink-0">
        <div className="flex items-center gap-1 text-(--dim)" {...infoOn('铺历史：开新世界给时间线填过去的帖子。选话题+时间段+数量，用批量写手按话题产一批草稿供你审核，采纳的以回溯时间戳发出。需先起模拟器并驱动目标世界。')}>
          <i className="ri-history-line" /> 铺历史 · 给时间线填过去的帖子
        </div>

        <div>
          <div className="text-(--dim) mb-1" {...infoOn('勾选要铺内容的话题——来自你在「话题」面板建的长期/一时话题。写手会照话题档案，用世界里合适的人（含主角）的口吻写。')}>话题（可多选）</div>
          {topics == null ? (
            <div className="text-(--dim)">加载话题…</div>
          ) : topics.length === 0 ? (
            <div className="text-(--dim)">还没有话题——先去「话题」面板建几个，写手才知道写什么。</div>
          ) : (
            <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1 border border-(--border) rounded p-1">
              {topics.map((name) => (
                <label key={name} className={`px-1.5 py-0.5 rounded border cursor-pointer ${selected.has(name) ? 'border-(--accent) text-(--accent)' : 'border-(--border) text-(--dim)'}`}>
                  <input type="checkbox" className="hidden" checked={selected.has(name)} onChange={() => toggleTopic(name)} />
                  {name}
                </label>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex items-center gap-1" {...infoOn('时间段的开始——历史帖会散布在开始到结束之间。默认是世界当前时间往前 90 天。格式 年-月-日 时:分:秒。')}>
            <span className="text-(--dim)">从</span>
            <input className={`${inputCls} w-40 ${from == null ? 'border-(--red)' : ''}`} value={fromStr} onChange={(e) => setFromStr(e.target.value)} />
          </label>
          <label className="flex items-center gap-1" {...infoOn('时间段的结束——通常填世界当前时间。')}>
            <span className="text-(--dim)">到</span>
            <input className={`${inputCls} w-40 ${to == null || !rangeValid ? 'border-(--red)' : ''}`} value={toStr} onChange={(e) => setToStr(e.target.value)} />
          </label>
          <label className="flex items-center gap-1" {...infoOn('每个话题生成多少条松散顶层帖。写手可能少交（有些人这话题不会开口），实际条数以产出为准。')}>
            <span className="text-(--dim)">每话题</span>
            <input type="number" min={1} className={`${inputCls} w-14`} value={perTopic} onChange={(e) => setPerTopic(Math.max(1, Number(e.target.value) || 1))} />
            <span className="text-(--dim)">条</span>
          </label>
          <label className="flex items-center gap-1 cursor-pointer" {...infoOn('顺带生成"当年的热帖串"——一条帖底下挂一串吵起来的回复，铺出来的历史更像真社区。')}>
            <input type="checkbox" checked={includePackages} onChange={(e) => setIncludePackages(e.target.checked)} />
            <span className="text-(--dim)">带热帖串</span>
          </label>
        </div>

        <div className="flex items-center gap-2">
          <button className={`${btnCls} border-(--accent) text-(--accent)`} disabled={!canDraft} onClick={() => void generate()}>
            {busy === 'draft' ? '生成中…' : '生成草稿'}
          </button>
          {!rangeValid && fromStr && toStr && <span className="text-(--red)">时间段不合法（结束须晚于开始）</span>}
          {err && <span className="text-(--red)">{err}</span>}
        </div>
        {result && (
          <div className="text-(--green)">
            已入库：{result.postsCreated} 条顶层 + {result.repliesCreated} 条回复，新建 {result.minted} 个说话人号。
            {result.notes?.length ? <span className="text-(--dim)">（{result.notes.length} 条跳过）</span> : null}
          </div>
        )}
      </div>

      {/* 审核区 */}
      <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-2">
        {!drafted ? (
          <div className="text-(--dim) mt-4 text-center">
            勾几个话题、定好时间段，点「生成草稿」——写出来的历史帖会在这里逐条给你改和挑。
          </div>
        ) : (
          <>
            {notes.length > 0 && (
              <div className="border border-(--border) rounded p-1.5 text-(--dim)">
                {notes.map((n, i) => <div key={i}>· {n}</div>)}
              </div>
            )}
            {posts.length === 0 && threads.length === 0 && <div className="text-(--dim)">这批没产出（看上面提示：可能组不出说话人或话题无档案）。</div>}

            {posts.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-(--dim)">松散历史帖（{posts.filter((p) => p.keep).length}/{posts.length}）</div>
                {posts.map((p) => (
                  <div key={p.id} className={`border rounded p-1.5 flex flex-col gap-1 ${p.keep ? 'border-(--border)' : 'border-(--border) opacity-45'}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input type="checkbox" checked={p.keep} onChange={(e) => editPost(p.id, { keep: e.target.checked })} />
                      <span className="text-(--accent)">{p.speaker ? `@${p.speaker}${p.displayName ? ` ${p.displayName}` : ''}` : `现造：${p.newSketch ?? ''}`}</span>
                      <span className="px-1 rounded border border-(--border) text-(--dim) text-[10px]">{p.topic}</span>
                      <span className="px-1 rounded border border-(--border) text-(--dim) text-[10px]">{STANCE_ZH[p.stance]}</span>
                      <input className={`${inputCls} w-40 ml-auto`} value={p.timeStr} onChange={(e) => editPost(p.id, { timeStr: e.target.value })} {...infoOn('这条帖发在过去的哪个时间点，可改。')} />
                    </div>
                    <textarea className={`${inputCls} w-full resize-y`} rows={2} value={p.text} onChange={(e) => editPost(p.id, { text: e.target.value })} />
                  </div>
                ))}
              </div>
            )}

            {threads.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-(--dim)">当年热帖串（{threads.filter((t) => t.keep).length}/{threads.length}）</div>
                {threads.map((t) => (
                  <div key={t.id} className={`border rounded p-1.5 flex flex-col gap-1 ${t.keep ? 'border-(--border)' : 'border-(--border) opacity-45'}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input type="checkbox" checked={t.keep} onChange={(e) => editThread(t.id, { keep: e.target.checked })} />
                      <span className="text-(--dim)">串 · {t.topic} · {t.nodes.length} 楼</span>
                      <input className={`${inputCls} w-40 ml-auto`} value={t.timeStr} onChange={(e) => editThread(t.id, { timeStr: e.target.value })} {...infoOn('根帖发在过去的哪个时间点，可改；回复会依次略后。')} />
                    </div>
                    {t.nodes.map((n, i) => (
                      <div key={i} className="flex flex-col gap-0.5" style={{ marginLeft: depthOf(t.nodes, i) * 14 }}>
                        <span className="text-[10px] text-(--accent)">
                          {n.op ? '楼主' : n.speaker ? `@${n.speaker}${n.displayName ? ` ${n.displayName}` : ''}` : n.newSketch ? `现造：${n.newSketch}` : '?'}
                          <span className="text-(--dim)"> · {STANCE_ZH[n.stance]}{i === 0 ? ' · 根帖' : ''}</span>
                        </span>
                        <textarea className={`${inputCls} w-full resize-y`} rows={2} value={n.text} onChange={(e) => editNodeText(t.id, i, e.target.value)} />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* 入库栏 */}
      {drafted && (posts.length > 0 || threads.length > 0) && (
        <div className="p-2 border-t border-(--border) flex items-center gap-2 shrink-0">
          <button className={`${btnCls} border-(--accent) text-(--accent)`} disabled={!keptCount || busy != null} onClick={() => void commit()}>
            {busy === 'commit' ? '入库中…' : `全部入库（${keptCount} 条）`}
          </button>
          <span className="text-(--dim)" {...infoOn('把勾选保留的草稿以各自的时间点真发出去。现造的说话人此时才建号；划掉的不入库、不建号。')}>划掉的不入库、不建号</span>
        </div>
      )}
    </div>
  );
}
