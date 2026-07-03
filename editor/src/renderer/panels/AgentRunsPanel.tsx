import { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { formatSimTime } from './trace-meta.js';

/**
 * Agent 记录面板（重建"看 agent 怎么跑"，设计 docs/llm-layer/m5-context-assembly.md §9 /
 * m5-editor-design §6）：把每个 LLM agent 的完整过程摊开供回放审计——提示词、工具调用链、
 * 产出/落库操作。数据源 = 编辑器后端 GET /api/agent-logs（gm_agent_log 表：生活线推演 life /
 * RP 回合 rp_round / Status 回写 status_writeback）。左列表（按 kind 过滤）｜右详情回放。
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
  life: { label: '生活线推演', color: 'var(--amber)' },
  rp_round: { label: 'RP 回合', color: 'var(--blue)' },
  status_writeback: { label: 'Status 回写', color: '#7e6bd6' },
};
const KIND_FILTERS = ['all', 'life', 'rp_round', 'status_writeback'] as const;

const POLL_MS = 4000;
const LIST_LIMIT = 100;

/** detail JSON 里已知的文本字段 → 展示标题（按此顺序渲染，未知字段最后 JSON 兜底）。 */
const TEXT_FIELDS: Array<[string, string]> = [
  ['reason', '触发理由'],
  ['trigger', '触发'],
  ['task', '任务'],
  ['eventDesc', '事件'],
  ['material', 'CA 备料'],
  ['userMessage', '用户消息'],
  ['system', '系统提示词'],
  ['summary', '产出总结'],
];

interface DetailLogStep {
  step?: number;
  role?: string;
  toolName?: string;
  toolInput?: unknown;
  content?: string;
}

export function AgentRunsPanel(_props: IDockviewPanelProps) {
  const [rows, setRows] = useState<AgentLogRow[]>([]);
  const [kind, setKind] = useState<(typeof KIND_FILTERS)[number]>('all');
  const [selId, setSelId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const backend = window.editor.backendUrl;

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

  const sel = useMemo(() => rows.find((r) => r.id === selId) ?? null, [rows, selId]);

  return (
    <div className="flex h-full min-h-0 text-xs text-(--text)">
      {/* 左：列表 + kind 过滤 */}
      <div className="w-90 shrink-0 flex flex-col border-r border-(--border) bg-(--panel2) min-h-0">
        <div className="flex items-center gap-1 px-3 py-2 border-b border-(--border)">
          <i className="ri-robot-2-line text-(--blue)" />
          <span className="font-semibold">Agent 记录</span>
          <span className="text-(--dim)">{rows.length}</span>
          <div className="ml-auto flex gap-1">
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
        </div>
        {error && <p className="px-3 py-2 text-(--pink)">编辑器后端不可达：{error}</p>}
        <div className="flex-1 overflow-y-auto">
          {rows.length === 0 && !error && (
            <p className="px-3 py-3 text-(--dim)">还没有记录——生活线推演 / RP 回合 / Status 回写发生后会出现在这里。</p>
          )}
          {rows.map((r) => {
            const meta = KIND_META[r.kind];
            return (
              <button
                key={r.id}
                onClick={() => setSelId(r.id)}
                className={`block w-full text-left px-3 py-2 border-b border-[#15171b] hover:bg-[#1a1d22] cursor-pointer ${selId === r.id ? 'bg-[#1a2230]' : ''}`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="px-1 rounded text-[10px] border" style={{ color: meta?.color ?? 'var(--dim)', borderColor: meta?.color ?? 'var(--border)' }}>
                    {meta?.label ?? r.kind}
                  </span>
                  <span className="text-(--dim)">{r.taskLabel}</span>
                  <span className="text-(--dim) ml-auto tabular-nums">{formatSimTime(r.simTime)}</span>
                </div>
                <div className="mt-0.5 truncate">{r.summary ?? '（无摘要）'}</div>
              </button>
            );
          })}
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

function RunDetail({ row }: { row: AgentLogRow }) {
  const meta = KIND_META[row.kind];
  let detail: Record<string, unknown> | null = null;
  try {
    detail = row.detail ? (JSON.parse(row.detail) as Record<string, unknown>) : null;
  } catch {
    detail = null;
  }
  const log = Array.isArray(detail?.log) ? (detail.log as DetailLogStep[]) : [];
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail ?? {})) {
    if (k === 'log' || TEXT_FIELDS.some(([f]) => f === k)) continue;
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
      {!detail && <p className="text-(--dim)">此记录无可回放的 detail。</p>}
      {detail &&
        TEXT_FIELDS.map(([field, label]) => {
          const v = detail[field];
          if (typeof v !== 'string' || !v.trim()) return null;
          return <Collapsible key={field} title={label} text={v} defaultOpen={field !== 'system' && field !== 'userMessage'} />;
        })}
      {log.length > 0 && (
        <section>
          <div className="font-semibold mb-1">工具调用链（{log.length} 步）</div>
          <div className="space-y-1">
            {log.map((s, i) => (
              <div key={i} className="border border-(--border) rounded p-2 bg-(--panel)">
                <div className="text-(--dim)">
                  第 {s.step ?? i + 1} 步 · {s.role === 'tool' ? `工具 ${s.toolName ?? ''}` : '模型输出'}
                </div>
                {s.toolInput !== undefined && (
                  <pre className="whitespace-pre-wrap break-all text-[11px] text-(--blue) mt-1">{JSON.stringify(s.toolInput)}</pre>
                )}
                {s.content && <pre className="whitespace-pre-wrap break-all text-[11px] mt-1">{s.content}</pre>}
              </div>
            ))}
          </div>
        </section>
      )}
      {Object.keys(rest).length > 0 && (
        <Collapsible title="其余字段" text={JSON.stringify(rest, null, 2)} defaultOpen />
      )}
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
