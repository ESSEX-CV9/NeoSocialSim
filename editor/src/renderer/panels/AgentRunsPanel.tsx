import { useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import { formatSimTime } from './trace-meta.js';
import { infoOn } from '../state/info-store.js';

/**
 * Agent 记录面板（重建"看 agent 怎么跑"，设计 docs/llm-layer/m5-context-assembly.md §9 /
 * m5-editor-design §6）：把每个 LLM agent 的完整过程摊开供回放审计——提示词、工具调用链、
 * 产出/落库操作。数据源 = 编辑器后端 GET /api/agent-logs（gm_agent_log 表：CA 备料 ca /
 * RP 回合 rp_round / 生活线推演 life / 状态回写 status_writeback / 批量生成 batch / 打包发布 publish）。
 * 左列表（按 kind 过滤 + beforeId 向早翻页）｜右详情回放。
 */

interface AgentLogRow {
  id: number;
  at: number;
  simTime: number;
  kind: string;
  taskLabel?: string;
  summary?: string;
  detail?: string;
}

const KIND_META: Record<string, { label: string; color: string }> = {
  ca: { label: 'CA 备料', color: 'var(--green)' },
  rp_round: { label: 'RP 回合', color: 'var(--blue)' },
  life: { label: '生活线推演', color: 'var(--amber)' },
  status_writeback: { label: '状态回写', color: '#7e6bd6' },
  batch: { label: '批量生成', color: '#22b8cf' },
  publish: { label: '打包发布', color: '#e0823d' },
  story: { label: '剧情推演', color: '#d6608f' },
};
const KIND_FILTERS = ['all', 'ca', 'rp_round', 'life', 'status_writeback', 'batch', 'publish', 'story'] as const;

const POLL_MS = 4000;
const LIST_LIMIT = 100;

/** detail JSON 里已知的长文本字段 → 展示标题（按此顺序渲染成可折叠块）。 */
const TEXT_FIELDS: Array<[string, string]> = [
  ['reason', '触发理由'],
  ['trigger', '触发'],
  ['task', '任务'],
  ['guidance', '作者引导语'],
  ['eventDesc', '事件'],
  ['material', '备料材料'],
  ['userMessage', '用户消息'],
  ['system', '系统提示词'],
  ['summary', '产出总结'],
  ['error', '错误'],
];

/** detail JSON 里已知的结构化字段 → 中文标题（未登记的字段按原名展示）。 */
const FIELD_LABELS: Record<string, string> = {
  applied: '落库的操作',
  rejected: '被拒的参数操作',
  outcome: '回合产出',
  request: '生成请求',
  inserted: '入库条目',
  looseCount: '松散条数',
  hasPackage: '含打包串',
  itemId: '库存条目',
  topic: '话题',
  floors: '楼层数',
  tokens: 'token 用量',
};

interface DetailLogStep {
  step?: number;
  role?: string;
  toolName?: string;
  toolInput?: unknown;
  content?: string;
  tokens?: { input?: number; output?: number };
}

/** batch 补货 detail.items 的条目形（打包树节点递归）。 */
interface BatchPkgNode {
  text?: string;
  stance?: string;
  genre?: string;
  replies?: BatchPkgNode[];
}
interface BatchItemRow {
  kind?: string;
  shape?: string;
  stance?: string;
  genre?: string;
  text?: string;
  pkg?: BatchPkgNode;
}

export function AgentRunsPanel(_props: PanelProps) {
  const [rows, setRows] = useState<AgentLogRow[]>([]);
  const [older, setOlder] = useState<AgentLogRow[]>([]);
  const [noMore, setNoMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [kind, setKind] = useState<(typeof KIND_FILTERS)[number]>('all');
  const [selId, setSelId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const backend = window.editor.backendUrl;

  useEffect(() => {
    setOlder([]);
    setNoMore(false);
  }, [kind]);

  useEffect(() => {
    let alive = true;
    async function poll(): Promise<void> {
      try {
        const u = new URL(`${backend}/api/agent-logs`);
        u.searchParams.set('limit', String(LIST_LIMIT));
        if (kind !== 'all') u.searchParams.set('kind', kind);
        const r = await fetch(u);
        if (!r.ok) throw new Error(`backend ${r.status}`);
        const j = (await r.json()) as { logs?: AgentLogRow[] };
        if (alive) {
          setRows(j.logs ?? []);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(String(e));
      }
    }
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [backend, kind]);

  /** 轮询头部（最新一页）+ 手动翻出的更早页合并去重。 */
  const merged = useMemo(() => {
    const seen = new Set(rows.map((r) => r.id));
    return [...rows, ...older.filter((o) => !seen.has(o.id))];
  }, [rows, older]);

  async function loadOlder(): Promise<void> {
    const last = merged[merged.length - 1];
    if (!last || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const u = new URL(`${backend}/api/agent-logs`);
      u.searchParams.set('limit', String(LIST_LIMIT));
      u.searchParams.set('beforeId', String(last.id));
      if (kind !== 'all') u.searchParams.set('kind', kind);
      const r = await fetch(u);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      const j = (await r.json()) as { logs?: AgentLogRow[] };
      const got = j.logs ?? [];
      if (got.length === 0) setNoMore(true);
      else setOlder((prev) => [...prev, ...got]);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingOlder(false);
    }
  }

  const sel = useMemo(() => merged.find((r) => r.id === selId) ?? null, [merged, selId]);

  return (
    <div className="flex h-full min-h-0 text-xs text-(--text)">
      {/* 左：列表 + kind 过滤 */}
      <div className="w-90 shrink-0 flex flex-col border-r border-(--border) bg-(--panel2) min-h-0">
        <div className="flex items-center gap-1 px-3 py-2 border-b border-(--border)">
          <i className="ri-robot-2-line text-(--blue)" />
          <span className="font-semibold">Agent 记录</span>
          <span className="text-(--dim)">{merged.length}</span>
        </div>
        <div className="flex flex-wrap gap-1 px-3 py-1.5 border-b border-(--border)" {...infoOn('按类型筛选：只看某一类 agent 干的活——写帖、备料、推演生活线、批量生成、打包发布…')}>
          {KIND_FILTERS.map((k) => (
            <button
              key={k}
              onClick={() => setKind(k)}
              className={`px-1.5 py-0.5 rounded border cursor-pointer ${kind === k ? 'border-(--blue) text-(--blue)' : 'border-(--border) text-(--dim) hover:text-(--text)'}`}
            >
              {k === 'all' ? '全部' : KIND_META[k]?.label ?? k}
            </button>
          ))}
        </div>
        {error && <p className="px-3 py-2 text-(--pink)">编辑器后端不可达：{error}</p>}
        <div className="flex-1 overflow-y-auto">
          {merged.length === 0 && !error && (
            <p className="px-3 py-3 text-(--dim)">还没有记录——agent 运行（备料 / 回合 / 推演 / 回写 / 批量生成 / 打包发布）后会出现在这里。</p>
          )}
          {merged.map((r) => {
            const meta = KIND_META[r.kind];
            return (
              <button
                key={r.id}
                onClick={() => setSelId(r.id)}
                className={`block w-full text-left px-3 py-2 border-b border-[#15171b] hover:bg-[#1a1d22] cursor-pointer ${selId === r.id ? 'bg-[#1a2230]' : ''}`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="px-1 rounded text-[10px] border shrink-0 whitespace-nowrap" style={{ color: meta?.color ?? 'var(--dim)', borderColor: meta?.color ?? 'var(--border)' }}>
                    {meta?.label ?? r.kind}
                  </span>
                  <span className="text-(--dim) truncate min-w-0 flex-1" title={r.taskLabel}>{r.taskLabel}</span>
                  <span className="text-(--dim) shrink-0 tabular-nums">{formatSimTime(r.simTime)}</span>
                </div>
                <div className="mt-0.5 truncate">{r.summary ?? '（无摘要）'}</div>
              </button>
            );
          })}
          {merged.length > 0 && !noMore && (
            <button
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
              className="block w-full text-center px-3 py-2 text-(--dim) hover:text-(--text) cursor-pointer"
            >
              {loadingOlder ? '加载中…' : '加载更早的记录'}
            </button>
          )}
        </div>
      </div>

      {/* 右：详情回放 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-3">
        {!sel && <p className="text-(--dim)">点左侧一条记录，回放它的完整过程（提示词 / 工具链 / 产出）。</p>}
        {sel && <RunDetail row={sel} />}
      </div>
    </div>
  );
}

/** 工具结果/结构化值：像 JSON 的字符串美化缩进，其余原样。 */
function prettyMaybeJson(text: string): string {
  const t = text.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(t), null, 2);
    } catch {
      /* 非 JSON 原样 */
    }
  }
  return text;
}

function RunDetail({ row }: { row: AgentLogRow }) {
  const meta = KIND_META[row.kind];
  let detail: Record<string, unknown> | null = null;
  try {
    detail = row.detail ? (JSON.parse(row.detail) as Record<string, unknown>) : null;
  } catch {
    detail = null;
  }
  const log = Array.isArray(detail?.log) ? (detail.log as DetailLogStep[]) : [];
  const batchItems = Array.isArray(detail?.items) ? (detail.items as BatchItemRow[]) : [];
  // 剧情推演的研究助理子循环（[{instruction, log}]）：逐趟按步回放，不落生 JSON。
  const researchRuns = Array.isArray(detail?.research)
    ? (detail.research as Array<{ instruction?: string; log?: DetailLogStep[] }>)
    : [];
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail ?? {})) {
    if (k === 'log' || k === 'items' || k === 'research' || TEXT_FIELDS.some(([f]) => f === k)) continue;
    rest[k] = v;
  }
  return (
    <div className="space-y-3 max-w-3xl">
      <div className="flex items-center gap-2">
        <span className="px-1.5 py-0.5 rounded text-[11px] border" style={{ color: meta?.color ?? 'var(--dim)', borderColor: meta?.color ?? 'var(--border)' }}>
          {meta?.label ?? row.kind}
        </span>
        <span className="font-semibold">{row.taskLabel}</span>
        <span className="text-(--dim)">模拟时间 {formatSimTime(row.simTime)} · 现实 {new Date(row.at).toLocaleString()}</span>
      </div>
      {row.summary && <p className="text-(--text)">{row.summary}</p>}
      {!detail && <p className="text-(--dim)">此记录没有可回放的详细过程。</p>}
      {detail &&
        TEXT_FIELDS.map(([field, label]) => {
          const v = detail[field];
          if (typeof v !== 'string' || !v.trim()) return null;
          return <Collapsible key={field} title={label} text={v} defaultOpen={field !== 'system' && field !== 'userMessage'} />;
        })}
      {log.length > 0 && (
        <section>
          <div className="font-semibold mb-1">运行过程（{log.length} 步）</div>
          <div className="space-y-1">
            {log.map((s, i) => (
              <LogStep key={i} step={s} index={i} />
            ))}
          </div>
        </section>
      )}
      {batchItems.length > 0 && (
        <section>
          <div className="font-semibold mb-1">入库条目（{batchItems.length} 条）</div>
          <div className="space-y-1">
            {batchItems.map((it, i) => (
              <BatchItemCard key={i} item={it} />
            ))}
          </div>
        </section>
      )}
      {researchRuns.length > 0 && (
        <section>
          <div className="font-semibold mb-1">研究助理（{researchRuns.length} 趟）</div>
          <div className="space-y-2">
            {researchRuns.map((r, i) => (
              <div key={i} className="border border-(--border) rounded p-2 bg-(--panel)">
                <div className="text-(--dim) mb-1">
                  <i className="ri-search-eye-line" /> 指令：<span className="text-(--text)">{r.instruction ?? '—'}</span>
                </div>
                <div className="space-y-1">
                  {(r.log ?? []).map((s, j) => (
                    <LogStep key={j} step={s} index={j} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {Object.keys(rest).length > 0 && (
        <section className="space-y-1">
          {Object.entries(rest).map(([k, v]) => {
            const label = FIELD_LABELS[k] ?? k;
            if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
              return (
                <div key={k}>
                  <span className="text-(--dim)">{label}</span>{' '}
                  <span className="break-all">{v === null ? '—' : typeof v === 'boolean' ? (v ? '是' : '否') : String(v)}</span>
                </div>
              );
            }
            return <Collapsible key={k} title={label} text={JSON.stringify(v, null, 2)} defaultOpen={false} />;
          })}
        </section>
      )}
    </div>
  );
}

/** 单步回放：模型输出（正文 + token 徽章）｜工具调用（工具名 + 入参键值 + 结果可折叠）。 */
function LogStep({ step: s, index }: { step: DetailLogStep; index: number }) {
  const isTool = s.role === 'tool';
  const params =
    isTool && s.toolInput && typeof s.toolInput === 'object' ? Object.entries(s.toolInput as Record<string, unknown>) : [];
  return (
    <div className="border border-(--border) rounded p-2 bg-(--panel)">
      <div className="flex items-center gap-2 text-(--dim)">
        <span>第 {s.step ?? index + 1} 步</span>
        {isTool ? (
          <span className="text-(--blue)">
            <i className="ri-tools-line" /> {s.toolName ?? '工具'}
          </span>
        ) : (
          <span className="text-(--text)">
            <i className="ri-chat-4-line" /> 模型输出
          </span>
        )}
        {s.tokens && (
          <span className="ml-auto tabular-nums text-[10px]">
            tokens 入 {s.tokens.input ?? 0} / 出 {s.tokens.output ?? 0}
          </span>
        )}
      </div>
      {params.length > 0 && (
        <div className="mt-1 space-y-0.5">
          {params.map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <span className="text-(--dim) shrink-0">{k}</span>
              <span className="break-all text-(--blue) text-[11px]">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
            </div>
          ))}
        </div>
      )}
      {s.content &&
        (isTool ? (
          <CollapsibleInline title="结果" text={prettyMaybeJson(s.content)} />
        ) : (
          <pre className="whitespace-pre-wrap break-words text-[11px] mt-1 leading-relaxed">{s.content}</pre>
        ))}
    </div>
  );
}

function Collapsible({ title, text, defaultOpen }: { title: string; text: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <section>
      <button onClick={() => setOpen((v) => !v)} className="font-semibold cursor-pointer hover:text-(--blue)">
        <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {title}
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed border border-(--border) rounded p-2 mt-1 bg-(--panel) max-h-96 overflow-y-auto">
          {text}
        </pre>
      )}
    </section>
  );
}

/** 一条补货入库条目：标记 chips + 正文；打包件递归摊开整棵回复树。 */
function BatchItemCard({ item }: { item: BatchItemRow }) {
  return (
    <div className="border border-(--border) rounded p-2 bg-(--panel)">
      <div className="flex items-center gap-1.5 flex-wrap mb-1">
        {item.kind === 'package' && <Chip text="打包串" color="#22b8cf" />}
        {item.shape && <Chip text={item.shape} />}
        {item.stance && <Chip text={item.stance} />}
        {item.genre && <Chip text={item.genre} />}
      </div>
      <p className="whitespace-pre-wrap wrap-break-word leading-relaxed">{item.text}</p>
      {item.pkg?.replies?.length ? <PkgReplies nodes={item.pkg.replies} depth={1} /> : null}
    </div>
  );
}

function PkgReplies({ nodes, depth }: { nodes: BatchPkgNode[]; depth: number }) {
  return (
    <div className="mt-1 space-y-1" style={{ marginLeft: Math.min(depth, 4) * 12 }}>
      {nodes.map((n, i) => (
        <div key={i} className="border-l-2 border-(--border) pl-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {n.stance && <Chip text={n.stance} />}
            {n.genre && <Chip text={n.genre} />}
          </div>
          <p className="whitespace-pre-wrap wrap-break-word leading-relaxed">{n.text}</p>
          {n.replies?.length ? <PkgReplies nodes={n.replies} depth={depth + 1} /> : null}
        </div>
      ))}
    </div>
  );
}

function Chip({ text, color }: { text: string; color?: string }) {
  return (
    <span className="px-1 rounded text-[10px] border" style={{ color: color ?? 'var(--dim)', borderColor: color ?? 'var(--border)' }}>
      {text}
    </span>
  );
}

/** 工具结果的行内折叠（默认收起，展开后限高滚动）。 */
function CollapsibleInline({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  const preview = text.replace(/\s+/g, ' ').slice(0, 120);
  return (
    <div className="mt-1">
      <button onClick={() => setOpen((v) => !v)} className="cursor-pointer text-(--dim) hover:text-(--text) text-left w-full">
        <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {title}
        {!open && <span className="ml-1 text-[10px]">{preview}{text.length > 120 ? '…' : ''}</span>}
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed border border-(--border) rounded p-2 mt-1 bg-(--panel2) max-h-72 overflow-y-auto">
          {text}
        </pre>
      )}
    </div>
  );
}
