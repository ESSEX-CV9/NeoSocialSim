import { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import type { InventoryItemView, InventoryListResponse, InventoryPackageNode } from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';

/**
 * 库存观察面板（L5-2 雏形，设计 docs/llm-layer/m5-content-production.md §3）：
 * 看 LLM 预生成库存的现状——各话题水位一览 + 条目列表（话题/形态/条目形态筛选）+ 打包树展开。
 * 数据源 = 编辑器后端 POST /api/inventory/list（代理模拟器只读控制口）；模拟器未运行则提示。
 */

const POLL_MS = 5000;

const STANCE_META: Record<string, { label: string; color: string }> = {
  support: { label: '支持', color: 'var(--green, #3ba55c)' },
  earnest: { label: '认真', color: 'var(--blue)' },
  neutral: { label: '中性', color: 'var(--dim)' },
  mock: { label: '玩梗', color: 'var(--amber)' },
  attack: { label: '敌意', color: 'var(--pink)' },
};

const SHAPE_FILTERS = [
  ['all', '全部形态'],
  ['standalone', '顶层帖'],
  ['reply', '回复'],
] as const;
const KIND_FILTERS = [
  ['all', '松散+打包'],
  ['loose', '松散'],
  ['package', '打包'],
] as const;

export function InventoryPanel(_props: IDockviewPanelProps) {
  const [data, setData] = useState<InventoryListResponse>({ items: [], counts: {} });
  const [topic, setTopic] = useState<string>('all');
  const [shape, setShape] = useState<(typeof SHAPE_FILTERS)[number][0]>('all');
  const [kind, setKind] = useState<(typeof KIND_FILTERS)[number][0]>('all');
  const [includeRetired, setIncludeRetired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const backend = window.editor.backendUrl;

  useEffect(() => {
    let alive = true;
    async function poll(): Promise<void> {
      try {
        const body: Record<string, unknown> = { limit: 300 };
        if (topic !== 'all') body.topic = topic;
        if (shape !== 'all') body.shape = shape;
        if (kind !== 'all') body.kind = kind;
        if (includeRetired) body.includeRetired = true;
        const r = await fetch(`${backend}/api/inventory/list`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(r.status === 503 ? '模拟器未运行' : `backend ${r.status}`);
        const j = (await r.json()) as InventoryListResponse;
        if (alive) {
          setData(j);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(String(e instanceof Error ? e.message : e));
      }
    }
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [backend, topic, shape, kind, includeRetired, reloadNonce]);

  const topics = useMemo(() => Object.keys(data.counts).sort(), [data.counts]);

  return (
    <div className="flex h-full min-h-0 flex-col text-xs text-(--text)">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--panel2)">
        <i className="ri-archive-2-line text-(--blue)" />
        <span className="font-semibold">库存</span>
        <span className="text-(--dim)">{data.items.length} 条</span>
        <select value={topic} onChange={(e) => setTopic(e.target.value)} className="ml-2 bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 cursor-pointer">
          <option value="all">全部话题</option>
          {topics.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <div className="flex gap-1">
          {SHAPE_FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setShape(k)} className={`px-1.5 py-0.5 rounded border cursor-pointer ${shape === k ? 'border-(--blue) text-(--blue)' : 'border-(--border) text-(--dim) hover:text-(--text)'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {KIND_FILTERS.map(([k, label]) => (
            <button key={k} onClick={() => setKind(k)} className={`px-1.5 py-0.5 rounded border cursor-pointer ${kind === k ? 'border-(--blue) text-(--blue)' : 'border-(--border) text-(--dim) hover:text-(--text)'}`}>
              {label}
            </button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-1 cursor-pointer text-(--dim)">
          <input type="checkbox" checked={includeRetired} onChange={(e) => setIncludeRetired(e.target.checked)} />
          含已退役
        </label>
      </div>

      {/* 水位一览 */}
      {topics.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 py-2 border-b border-(--border)">
          {topics.map((t) => {
            const c = data.counts[t]!;
            return (
              <button key={t} onClick={() => setTopic(topic === t ? 'all' : t)} className={`px-2 py-0.5 rounded border cursor-pointer ${topic === t ? 'border-(--blue) text-(--blue)' : 'border-(--border)'}`}>
                {t} <span className="text-(--dim)">帖 {c.standalone} · 回复 {c.reply}</span>
              </button>
            );
          })}
        </div>
      )}

      {error && <p className="px-3 py-2 text-(--pink)">{error}</p>}
      <div className="flex-1 overflow-y-auto">
        {data.items.length === 0 && !error && (
          <p className="px-3 py-3 text-(--dim)">还没有库存——配置 batch 环节模型并给世界写长青话题（evergreen-topics.json）或注入活跃话题后，水位补水会把这里填起来。</p>
        )}
        {data.items.map((it) => (
          <ItemRow key={it.id} item={it} backend={backend} onChanged={() => setReloadNonce((n) => n + 1)} />
        ))}
      </div>
    </div>
  );
}

function StanceChip({ stance }: { stance: string }) {
  const meta = STANCE_META[stance];
  return (
    <span className="px-1 rounded text-[10px] border" style={{ color: meta?.color ?? 'var(--dim)', borderColor: meta?.color ?? 'var(--border)' }}>
      {meta?.label ?? stance}
    </span>
  );
}

function ItemRow({ item, backend, onChanged }: { item: InventoryItemView; backend: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [reviving, setReviving] = useState(false);
  const [reviveErr, setReviveErr] = useState<string | null>(null);

  async function revive(): Promise<void> {
    setReviving(true);
    setReviveErr(null);
    try {
      const r = await fetch(`${backend}/api/inventory/revive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id }),
      });
      if (!r.ok) throw new Error(r.status === 503 ? '模拟器未运行' : `backend ${r.status}`);
      onChanged();
    } catch (e) {
      setReviveErr(String(e instanceof Error ? e.message : e));
    } finally {
      setReviving(false);
    }
  }

  return (
    <div className={`px-3 py-2 border-b border-[#15171b] ${item.retired ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-1.5">
        <span className="text-(--dim)">#{item.id}</span>
        <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">{item.topic}</span>
        <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">{item.shape === 'standalone' ? '顶层帖' : '回复'}</span>
        {item.ownerHandle ? (
          <span className="px-1 rounded text-[10px] border border-(--blue) text-(--blue)" title="归属：生成时绑定的说话人，发布只让主人发出">@{item.ownerHandle}</span>
        ) : (
          item.kind === 'loose' && <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)" title="v2 前的无主旧数据，发布侧按作废处理">无主</span>
        )}
        {item.kind === 'package' && <span className="px-1 rounded text-[10px] border border-(--amber) text-(--amber)">打包</span>}
        {item.kind === 'package' && !item.ownerHandle && item.pkg?.newPersona && (
          <span className="px-1 rounded text-[10px] border border-(--amber) text-(--amber)" title={item.pkg.newPersona.sketch}>现造当事人</span>
        )}
        <StanceChip stance={item.stance} />
        {item.genre && <span className="text-(--dim) text-[10px]">{item.genre}</span>}
        {item.lifespan === 'topical' && <span className="text-(--dim) text-[10px]">时事</span>}
        {item.retired ? <span className="text-(--pink) text-[10px]">已退役</span> : null}
        {item.retired ? (
          <button
            onClick={() => void revive()}
            disabled={reviving}
            title="强制再次使用：退役→在役、重置复用闸；打包串会被重新发布一遍"
            className="px-1.5 py-0.5 rounded border border-(--green,#3ba55c) text-(--green,#3ba55c) hover:bg-(--panel2) cursor-pointer text-[10px] disabled:opacity-50"
          >
            <i className="ri-refresh-line" /> {reviving ? '复活中…' : '强制再次使用'}
          </button>
        ) : null}
        {reviveErr && <span className="text-(--pink) text-[10px]">{reviveErr}</span>}
        <span className="ml-auto text-(--dim) tabular-nums">
          用 {item.usedCount} 次 · {formatSimTime(item.createdAtSim)}
        </span>
      </div>
      <div className="mt-0.5 whitespace-pre-wrap break-words">{item.text}</div>
      {item.pkg?.replies?.length ? (
        <button onClick={() => setOpen((v) => !v)} className="mt-1 text-(--dim) hover:text-(--blue) cursor-pointer">
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 配套回复树（{countNodes(item.pkg) - 1} 条）
        </button>
      ) : null}
      {open && item.pkg?.replies?.length ? <PackageTree nodes={item.pkg.replies} depth={1} /> : null}
    </div>
  );
}

function countNodes(node: InventoryPackageNode): number {
  return 1 + (node.replies ?? []).reduce((s, n) => s + countNodes(n), 0);
}

function PackageTree({ nodes, depth }: { nodes: InventoryPackageNode[]; depth: number }) {
  return (
    <div className="mt-1 space-y-1" style={{ marginLeft: depth * 14 }}>
      {nodes.map((n, i) => (
        <div key={i}>
          <div className="border border-(--border) rounded px-2 py-1 bg-(--panel)">
            <StanceChip stance={n.stance} />{' '}
            {n.speaker && <span className="px-1 rounded text-[10px] border border-(--blue) text-(--blue)">@{n.speaker}</span>}
            {n.newPersona && <span className="px-1 rounded text-[10px] border border-(--amber) text-(--amber)" title={n.newPersona.sketch}>现造当事人</span>}{' '}
            <span className="whitespace-pre-wrap break-words">{n.text}</span>
          </div>
          {n.replies?.length ? <PackageTree nodes={n.replies} depth={depth + 1} /> : null}
        </div>
      ))}
    </div>
  );
}
