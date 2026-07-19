import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { formatSimTime } from './trace-meta.js';
import { infoOn } from '../state/info-store.js';
import { useActiveWorld } from '../hooks/useActiveWorld.js';

/**
 * Agent 记录面板（重建"看 agent 怎么跑"，设计 docs/llm-layer/m5-context-assembly.md §9 /
 * m5-editor-design §6）：把每个 LLM agent 的完整过程摊开供回放审计——提示词、工具调用链、
 * 产出/落库操作。数据源 = 编辑器后端 GET /api/agent-logs（gm_agent_log 表：CA 备料 ca /
 * RP 回合 rp_round / 生活线推演 life / 状态回写 status_writeback / 批量生成 batch / 打包发布 publish）。
 * 左列表（按 kind 过滤 + beforeId 向早翻页）｜右详情回放。
 * 已按重构重建表现层：设计系统令牌 + 全 i18n；数据逻辑复用。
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

/** kind → 徽章色（令牌）。 */
const KIND_COLOR: Record<string, string> = {
  ca: 'var(--good)',
  rp_round: 'var(--accent)',
  life: 'var(--warn)',
  status_writeback: 'var(--accent-2)',
  batch: 'var(--c3)',
  publish: 'var(--warn)',
  story: 'var(--crit)',
};
const KIND_FILTERS = ['all', 'ca', 'rp_round', 'life', 'status_writeback', 'batch', 'publish', 'story'] as const;

const POLL_MS = 4000;
const LIST_LIMIT = 100;

/** detail JSON 里已知的长文本字段（按此顺序渲染成可折叠块，标题走 i18n agentruns.text.<field>）。 */
const TEXT_FIELDS = [
  'reason',
  'trigger',
  'task',
  'guidance',
  'eventDesc',
  'material',
  'userMessage',
  'system',
  'summary',
  'error',
] as const;

/** detail JSON 里已知的结构化字段（有 i18n 标题；未登记的按原名展示）。 */
const KNOWN_FIELDS = new Set([
  'applied',
  'rejected',
  'outcome',
  'request',
  'inserted',
  'looseCount',
  'hasPackage',
  'itemId',
  'topic',
  'floors',
  'tokens',
]);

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

type TFn = (key: string, vars?: Record<string, string | number>) => string;

function kindLabel(t: TFn, kind: string): string {
  if (kind === 'all') return t('agentruns.filter.all');
  return kind in KIND_COLOR ? t(`agentruns.kind.${kind}`) : kind;
}
function fieldLabel(t: TFn, field: string): string {
  return KNOWN_FIELDS.has(field) ? t(`agentruns.field.${field}`) : field;
}

export function AgentRunsPanel(_props: PanelProps) {
  const { t } = useI18n();
  const [rows, setRows] = useState<AgentLogRow[]>([]);
  const [older, setOlder] = useState<AgentLogRow[]>([]);
  const [noMore, setNoMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [kind, setKind] = useState<(typeof KIND_FILTERS)[number]>('all');
  const [selId, setSelId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const backend = window.editor.backendUrl;
  const worldId = useActiveWorld().id;

  // 记录类型筛选（kind）或活动世界（worldId）变化都要把翻页/选中/列表清干净：
  // 后端 /api/agent-logs 跟随活动世界，切世界后旧世界翻出的 older 若与新世界 rows 拼接会混显，
  // selId 也可能指向只存在于旧 older 的 id 致右详情显示上个世界内容。清空后由轮询重新拉当前世界最新页。
  useEffect(() => {
    setOlder([]);
    setNoMore(false);
    setSelId(null);
    setRows([]);
  }, [kind, worldId]);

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
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [backend, kind, worldId]);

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
      <div className="w-90 shrink-0 flex flex-col border-r border-(--border) bg-(--glass-2) backdrop-blur-md min-h-0">
        <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-(--border)">
          <i className="ri-robot-2-line text-(--accent)" />
          <span className="font-semibold">{t('agentruns.title')}</span>
          <span className="text-(--text-dim)">{merged.length}</span>
        </div>
        <div className="flex flex-wrap gap-1 px-3 py-1.5 border-b border-(--border)" {...infoOn(t('agentruns.filter.info'))}>
          {KIND_FILTERS.map((k) => {
            const active = kind === k;
            return (
              <button
                key={k}
                onClick={() => setKind(k)}
                className={`px-1.5 py-0.5 rounded border cursor-pointer transition-colors ${active ? 'border-(--accent) text-(--accent)' : 'border-(--border) text-(--text-dim) hover:bg-(--surface)'}`}
                style={active ? { backgroundColor: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
              >
                {kindLabel(t, k)}
              </button>
            );
          })}
        </div>
        {error && <p className="px-3 py-2 text-(--crit)">{t('agentruns.backendDown', { error })}</p>}
        <div className="flex-1 overflow-y-auto">
          {merged.length === 0 && !error && (
            <p className="px-3 py-3 text-(--text-dim)">{t('agentruns.empty')}</p>
          )}
          {merged.map((r) => {
            const color = KIND_COLOR[r.kind];
            const active = selId === r.id;
            return (
              <button
                key={r.id}
                onClick={() => setSelId(r.id)}
                className={`block w-full text-left px-3 py-2 border-b border-(--border) cursor-pointer transition-colors ${active ? 'text-(--accent)' : 'hover:bg-(--surface)'}`}
                style={active ? { backgroundColor: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}
              >
                <div className="flex items-center gap-1.5">
                  <span className="px-1 rounded text-[10px] border shrink-0 whitespace-nowrap" style={{ color: color ?? 'var(--text-dim)', borderColor: color ?? 'var(--border)' }}>
                    {kindLabel(t, r.kind)}
                  </span>
                  <span className="text-(--text-dim) truncate min-w-0 flex-1" title={r.taskLabel}>{r.taskLabel}</span>
                  <span className="text-(--text-dim) shrink-0 tabular-nums">{formatSimTime(r.simTime)}</span>
                </div>
                <div className="mt-0.5 truncate text-(--text)">{r.summary ?? t('agentruns.noSummary')}</div>
              </button>
            );
          })}
          {merged.length > 0 && !noMore && (
            <button
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
              className="block w-full text-center px-3 py-2 text-(--text-dim) hover:text-(--text) cursor-pointer transition-colors"
            >
              {loadingOlder ? t('agentruns.loadingOlder') : t('agentruns.loadOlder')}
            </button>
          )}
        </div>
      </div>

      {/* 右：详情回放 */}
      <div className="flex-1 min-w-0 overflow-y-auto p-3">
        {!sel && <p className="text-(--text-dim)">{t('agentruns.pickHint')}</p>}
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
  const { t } = useI18n();
  const color = KIND_COLOR[row.kind];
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
    if (k === 'log' || k === 'items' || k === 'research' || (TEXT_FIELDS as readonly string[]).includes(k)) continue;
    rest[k] = v;
  }
  return (
    <div className="space-y-3 max-w-3xl">
      <div className="flex items-center gap-2">
        <span className="px-1.5 py-0.5 rounded text-[11px] border" style={{ color: color ?? 'var(--text-dim)', borderColor: color ?? 'var(--border)' }}>
          {kindLabel(t, row.kind)}
        </span>
        <span className="font-semibold">{row.taskLabel}</span>
        <span className="text-(--text-dim)">{t('agentruns.detail.time', { simTime: formatSimTime(row.simTime), real: new Date(row.at).toLocaleString() })}</span>
      </div>
      {row.summary && <p className="text-(--text)">{row.summary}</p>}
      {!detail && <p className="text-(--text-dim)">{t('agentruns.noDetail')}</p>}
      {detail &&
        TEXT_FIELDS.map((field) => {
          const v = detail[field];
          if (typeof v !== 'string' || !v.trim()) return null;
          return <Collapsible key={field} title={t(`agentruns.text.${field}`)} text={v} defaultOpen={field !== 'system' && field !== 'userMessage'} />;
        })}
      {log.length > 0 && (
        <section>
          <div className="font-semibold mb-1">{t('agentruns.log.title', { n: log.length })}</div>
          <div className="space-y-1">
            {log.map((s, i) => (
              <LogStep key={i} step={s} index={i} />
            ))}
          </div>
        </section>
      )}
      {batchItems.length > 0 && (
        <section>
          <div className="font-semibold mb-1">{t('agentruns.batchItems.title', { n: batchItems.length })}</div>
          <div className="space-y-1">
            {batchItems.map((it, i) => (
              <BatchItemCard key={i} item={it} />
            ))}
          </div>
        </section>
      )}
      {researchRuns.length > 0 && (
        <section>
          <div className="font-semibold mb-1">{t('agentruns.research.title', { n: researchRuns.length })}</div>
          <div className="space-y-2">
            {researchRuns.map((r, i) => (
              <div key={i} className="border border-(--border) rounded-[10px] p-2 bg-(--surface)">
                <div className="text-(--text-dim) mb-1">
                  <i className="ri-search-eye-line" /> {t('agentruns.research.instructionLabel')}<span className="text-(--text)">{r.instruction ?? '—'}</span>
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
            const label = fieldLabel(t, k);
            if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
              return (
                <div key={k}>
                  <span className="text-(--text-dim)">{label}</span>{' '}
                  <span className="break-all">{v === null ? '—' : typeof v === 'boolean' ? (v ? t('agentruns.yes') : t('agentruns.no')) : String(v)}</span>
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
  const { t } = useI18n();
  const isTool = s.role === 'tool';
  const params =
    isTool && s.toolInput && typeof s.toolInput === 'object' ? Object.entries(s.toolInput as Record<string, unknown>) : [];
  return (
    <div className="border border-(--border) rounded-[10px] p-2 bg-(--surface)">
      <div className="flex items-center gap-2 text-(--text-dim)">
        <span>{t('agentruns.log.step', { n: s.step ?? index + 1 })}</span>
        {isTool ? (
          <span className="text-(--accent)">
            <i className="ri-tools-line" /> {s.toolName ?? t('agentruns.log.tool')}
          </span>
        ) : (
          <span className="text-(--text)">
            <i className="ri-chat-4-line" /> {t('agentruns.log.modelOutput')}
          </span>
        )}
        {s.tokens && (
          <span className="ml-auto tabular-nums text-[10px]">
            {t('agentruns.log.tokens', { in: s.tokens.input ?? 0, out: s.tokens.output ?? 0 })}
          </span>
        )}
      </div>
      {params.length > 0 && (
        <div className="mt-1 space-y-0.5">
          {params.map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <span className="text-(--text-dim) shrink-0">{k}</span>
              <span className="break-all text-(--accent) text-[11px]">{typeof v === 'string' ? v : JSON.stringify(v)}</span>
            </div>
          ))}
        </div>
      )}
      {s.content &&
        (isTool ? (
          <CollapsibleInline title={t('agentruns.log.result')} text={prettyMaybeJson(s.content)} />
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
      <button onClick={() => setOpen((v) => !v)} className="font-semibold cursor-pointer hover:text-(--accent)">
        <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {title}
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed border border-(--border) rounded p-2 mt-1 bg-(--surface) max-h-96 overflow-y-auto">
          {text}
        </pre>
      )}
    </section>
  );
}

/** 一条补货入库条目：标记 chips + 正文；打包件递归摊开整棵回复树。 */
function BatchItemCard({ item }: { item: BatchItemRow }) {
  const { t } = useI18n();
  return (
    <div className="border border-(--border) rounded-[10px] p-2 bg-(--surface)">
      <div className="flex items-center gap-1.5 flex-wrap mb-1">
        {item.kind === 'package' && <Pill text={t('agentruns.chip.package')} color="var(--c3)" />}
        {item.shape && <Pill text={item.shape} />}
        {item.stance && <Pill text={item.stance} />}
        {item.genre && <Pill text={item.genre} />}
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
            {n.stance && <Pill text={n.stance} />}
            {n.genre && <Pill text={n.genre} />}
          </div>
          <p className="whitespace-pre-wrap wrap-break-word leading-relaxed">{n.text}</p>
          {n.replies?.length ? <PkgReplies nodes={n.replies} depth={depth + 1} /> : null}
        </div>
      ))}
    </div>
  );
}

function Pill({ text, color }: { text: string; color?: string }) {
  return (
    <span className="px-1 rounded text-[10px] border" style={{ color: color ?? 'var(--text-dim)', borderColor: color ?? 'var(--border)' }}>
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
      <button onClick={() => setOpen((v) => !v)} className="cursor-pointer text-(--text-dim) hover:text-(--text) text-left w-full transition-colors">
        <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {title}
        {!open && <span className="ml-1 text-[10px]">{preview}{text.length > 120 ? '…' : ''}</span>}
      </button>
      {open && (
        <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed border border-(--border) rounded p-2 mt-1 bg-(--surface) max-h-72 overflow-y-auto">
          {text}
        </pre>
      )}
    </div>
  );
}
