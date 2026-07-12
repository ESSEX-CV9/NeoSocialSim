import { useEffect, useState } from 'react';
import { Button, Checkbox, Chip, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type { HistoryCommitResponse, HistoryDraftPost, HistoryDraftResponse, HistoryDraftThread, InventoryStance } from '@socialsim/shared';
import { infoOn } from '../state/info-store.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 铺历史面板（剩余功能清单 #30）：开新世界给时间线填过去的帖子。
 * 选话题 + 时间段 + 每话题条数 → 「生成草稿」经模拟器批量写手按话题产一批草稿（不入库）→
 * 逐条改正文/改时刻/划掉 → 「全部入库」以回溯时间戳真发出（现造说话人此时才建号）。
 * 生成与发布都在模拟器侧（人口/话题/大模型在那儿），本面板经编辑器后端代理控制口；模拟器没起返回 503。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；生成/审核/入库逻辑复用。
 */

const DAY_MS = 86_400_000;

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
  const { t } = useI18n();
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

  const stanceLabel = (s: InventoryStance): string => t(`history.stance.${s}`);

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
        (d.topics ?? []).forEach((tp) => names.add(tp.name));
        (a.topics ?? []).forEach((tp) => names.add(tp.title));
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
  const keptCount = posts.filter((p) => p.keep).length + threads.filter((th) => th.keep).length;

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
      if (!res.ok || !r.ok) { setErr(r.error ?? t('history.backendError', { status: res.status })); return; }
      setPosts((r.posts ?? []).map((p) => ({ ...p, keep: true, timeStr: formatSimTime(p.atSim) })));
      setThreads((r.threads ?? []).map((th) => ({ ...th, keep: true, timeStr: formatSimTime(th.atSim) })));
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
      const outThreads = threads.filter((th) => th.keep).map(({ keep, timeStr, ...th }) => ({ ...th, atSim: parseSimTime(timeStr) ?? th.atSim }));
      const res = await fetch(`${backend}/api/history/commit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ posts: outPosts, threads: outThreads }),
      });
      const r = (await res.json()) as HistoryCommitResponse & { error?: string };
      if (!res.ok || !r.ok) { setErr(r.error ?? t('history.backendError', { status: res.status })); return; }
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
    setThreads((prev) => prev.map((th) => (th.id === id ? { ...th, ...patch } : th)));
  }
  function editNodeText(tid: string, idx: number, text: string): void {
    setThreads((prev) => prev.map((th) => (th.id === tid ? { ...th, nodes: th.nodes.map((n, i) => (i === idx ? { ...n, text } : n)) } : th)));
  }

  return (
    <div className="h-full flex flex-col text-xs text-(--text)">
      {/* 设置区 */}
      <div className="p-3 border-b border-(--border) flex flex-col gap-2 shrink-0">
        <div className="flex items-center gap-1.5 text-(--text-dim)" {...infoOn(t('history.header.info'))}>
          <i className="ri-history-line text-(--accent)" /> {t('history.title')}
        </div>

        <div>
          <div className="text-(--text-dim) mb-1" {...infoOn(t('history.topics.info'))}>{t('history.topics.label')}</div>
          {topics == null ? (
            <div className="text-(--text-dim)">{t('history.topics.loading')}</div>
          ) : topics.length === 0 ? (
            <div className="text-(--text-dim)">{t('history.topics.empty')}</div>
          ) : (
            <div className="max-h-28 overflow-y-auto flex flex-wrap gap-1 border border-(--border) rounded-[10px] p-1">
              {topics.map((name) => {
                const on = selected.has(name);
                return (
                  <button
                    key={name}
                    onClick={() => toggleTopic(name)}
                    className={`px-1.5 py-0.5 rounded border cursor-pointer transition-colors ${on ? 'border-(--accent) text-(--accent)' : 'border-(--border) text-(--text-dim) hover:bg-(--surface)'}`}
                    style={on ? { backgroundColor: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="flex items-center gap-1" {...infoOn(t('history.from.info'))}>
            <span className="text-(--text-dim)">{t('history.from')}</span>
            <input className={`ui-input w-40 ${from == null ? 'border-(--crit)' : ''}`} value={fromStr} onChange={(e) => setFromStr(e.target.value)} />
          </label>
          <label className="flex items-center gap-1" {...infoOn(t('history.to.info'))}>
            <span className="text-(--text-dim)">{t('history.to')}</span>
            <input className={`ui-input w-40 ${to == null || !rangeValid ? 'border-(--crit)' : ''}`} value={toStr} onChange={(e) => setToStr(e.target.value)} />
          </label>
          <label className="flex items-center gap-1" {...infoOn(t('history.perTopic.info'))}>
            <span className="text-(--text-dim)">{t('history.perTopic')}</span>
            <input type="number" min={1} className="ui-input w-14" value={perTopic} onChange={(e) => setPerTopic(Math.max(1, Number(e.target.value) || 1))} />
            <span className="text-(--text-dim)">{t('history.perTopic.unit')}</span>
          </label>
          <span {...infoOn(t('history.packages.info'))}>
            <Checkbox checked={includePackages} onChange={setIncludePackages}>
              <span className="text-(--text-dim)">{t('history.packages')}</span>
            </Checkbox>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" icon="ri-quill-pen-line" disabled={!canDraft} onClick={() => void generate()}>
            {busy === 'draft' ? t('history.drafting') : t('history.draft')}
          </Button>
          {!rangeValid && fromStr && toStr && <span className="text-(--crit)">{t('history.rangeInvalid')}</span>}
          {err && <span className="text-(--crit)">{err}</span>}
        </div>
        {result && (
          <div className="text-(--good)">
            {t('history.result', { posts: result.postsCreated, replies: result.repliesCreated, minted: result.minted })}
            {result.notes?.length ? <span className="text-(--text-dim)">{t('history.result.skipped', { n: result.notes.length })}</span> : null}
          </div>
        )}
      </div>

      {/* 审核区 */}
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2">
        {!drafted ? (
          <div className="text-(--text-dim) mt-4 text-center">
            {t('history.emptyDraft')}
          </div>
        ) : (
          <>
            {notes.length > 0 && (
              <div className="border border-(--border) rounded-[10px] bg-(--surface) p-1.5 text-(--text-dim)">
                {notes.map((n, i) => <div key={i}>· {n}</div>)}
              </div>
            )}
            {posts.length === 0 && threads.length === 0 && <div className="text-(--text-dim)">{t('history.noOutput')}</div>}

            {posts.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-(--text-dim)">{t('history.loosePosts', { kept: posts.filter((p) => p.keep).length, total: posts.length })}</div>
                {posts.map((p) => (
                  <div key={p.id} className={`border border-(--border) rounded-[10px] bg-(--surface) p-1.5 flex flex-col gap-1 ${p.keep ? '' : 'opacity-45'}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Checkbox checked={p.keep} onChange={(v) => editPost(p.id, { keep: v })} />
                      <span className="text-(--accent)">{p.speaker ? `@${p.speaker}${p.displayName ? ` ${p.displayName}` : ''}` : t('history.mint', { sketch: p.newSketch ?? '' })}</span>
                      <Chip>{p.topic}</Chip>
                      <Chip>{stanceLabel(p.stance)}</Chip>
                      <span className="ml-auto" {...infoOn(t('history.postTime.info'))}>
                        <input className="ui-input w-40" value={p.timeStr} onChange={(e) => editPost(p.id, { timeStr: e.target.value })} />
                      </span>
                    </div>
                    <textarea className="ui-input w-full resize-y" rows={2} value={p.text} onChange={(e) => editPost(p.id, { text: e.target.value })} />
                  </div>
                ))}
              </div>
            )}

            {threads.length > 0 && (
              <div className="flex flex-col gap-1">
                <div className="text-(--text-dim)">{t('history.threads', { kept: threads.filter((th) => th.keep).length, total: threads.length })}</div>
                {threads.map((th) => (
                  <div key={th.id} className={`border border-(--border) rounded-[10px] bg-(--surface) p-1.5 flex flex-col gap-1 ${th.keep ? '' : 'opacity-45'}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Checkbox checked={th.keep} onChange={(v) => editThread(th.id, { keep: v })} />
                      <span className="text-(--text-dim)">{t('history.threadLabel', { topic: th.topic, n: th.nodes.length })}</span>
                      <span className="ml-auto" {...infoOn(t('history.threadTime.info'))}>
                        <input className="ui-input w-40" value={th.timeStr} onChange={(e) => editThread(th.id, { timeStr: e.target.value })} />
                      </span>
                    </div>
                    {th.nodes.map((n, i) => (
                      <div key={i} className="flex flex-col gap-0.5" style={{ marginLeft: depthOf(th.nodes, i) * 14 }}>
                        <span className="text-[10px] text-(--accent)">
                          {n.op ? t('history.op') : n.speaker ? `@${n.speaker}${n.displayName ? ` ${n.displayName}` : ''}` : n.newSketch ? t('history.mint', { sketch: n.newSketch }) : t('history.unknown')}
                          <span className="text-(--text-dim)"> · {stanceLabel(n.stance)}{i === 0 ? ` · ${t('history.rootPost')}` : ''}</span>
                        </span>
                        <textarea className="ui-input w-full resize-y" rows={2} value={n.text} onChange={(e) => editNodeText(th.id, i, e.target.value)} />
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
        <div className="p-3 border-t border-(--border) bg-(--glass-2) backdrop-blur-md flex items-center gap-2 shrink-0">
          <Button variant="primary" size="sm" icon="ri-send-plane-line" disabled={!keptCount || busy != null} onClick={() => void commit()}>
            {busy === 'commit' ? t('history.committing') : t('history.commitAll', { n: keptCount })}
          </Button>
          <span className="text-(--text-dim)" {...infoOn(t('history.commit.info'))}>{t('history.commit.hint')}</span>
        </div>
      )}
    </div>
  );
}
