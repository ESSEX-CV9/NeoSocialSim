import { useEffect, useMemo, useState } from 'react';
import { Button, Chip, Checkbox, Segmented, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type { InventoryItemView, InventoryListResponse, InventoryPackageNode } from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';

/**
 * 库存观察面板（L5-2 雏形，设计 docs/llm-layer/m5-content-production.md §3）：
 * 看 LLM 预生成库存的现状——各话题水位一览 + 条目列表（话题/形态/条目形态筛选）+ 打包树展开。
 * 数据源 = 编辑器后端 POST /api/inventory/list（代理模拟器只读控制口）；模拟器未运行则提示。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据逻辑复用。
 */

const POLL_MS = 5000;

/** 立场 → 令牌色（保留五种可区分色，只用允许的令牌）。 */
const STANCE_COLOR: Record<string, string> = {
  support: 'var(--good)',
  earnest: 'var(--accent)',
  neutral: 'var(--text-dim)',
  mock: 'var(--warn)',
  attack: 'var(--crit)',
};

export function InventoryPanel(_props: PanelProps) {
  const { t } = useI18n();
  const [data, setData] = useState<InventoryListResponse>({ items: [], counts: {} });
  const [topic, setTopic] = useState<string>('all');
  const [shape, setShape] = useState<'all' | 'standalone' | 'reply'>('all');
  const [kind, setKind] = useState<'all' | 'loose' | 'package'>('all');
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
        if (!r.ok) throw new Error(r.status === 503 ? t('inventory.simOffline') : t('inventory.backendError', { status: r.status }));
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
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [backend, topic, shape, kind, includeRetired, reloadNonce]);

  const topics = useMemo(() => Object.keys(data.counts).sort(), [data.counts]);

  return (
    <div className="flex h-full min-h-0 flex-col text-xs text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <i className="ri-archive-2-line text-(--accent)" />
        <span className="font-semibold">{t('inventory.title')}</span>
        <span className="text-(--text-dim)">{t('inventory.count', { n: data.items.length })}</span>
        <select value={topic} onChange={(e) => setTopic(e.target.value)} className="ui-input ml-2 px-1.5 py-0.5">
          <option value="all">{t('inventory.topic.all')}</option>
          {topics.map((tp) => (
            <option key={tp} value={tp}>{tp}</option>
          ))}
        </select>
        <Segmented
          value={shape}
          onChange={setShape}
          options={[
            { value: 'all', label: t('inventory.shape.all') },
            { value: 'standalone', label: t('inventory.shape.standalone') },
            { value: 'reply', label: t('inventory.shape.reply') },
          ]}
        />
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: 'all', label: t('inventory.kind.all') },
            { value: 'loose', label: t('inventory.kind.loose') },
            { value: 'package', label: t('inventory.kind.package') },
          ]}
        />
        <Checkbox className="ml-auto text-(--text-dim)" checked={includeRetired} onChange={setIncludeRetired}>
          {t('inventory.includeRetired')}
        </Checkbox>
      </div>

      {/* 水位一览 */}
      {topics.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 py-2 border-b border-(--border)">
          {topics.map((tp) => {
            const c = data.counts[tp]!;
            const active = topic === tp;
            return (
              <button
                key={tp}
                onClick={() => setTopic(active ? 'all' : tp)}
                className={`px-2 py-0.5 rounded-[10px] border cursor-pointer transition-colors ${active ? 'border-(--accent) text-(--accent)' : 'border-(--border) hover:bg-(--surface)'}`}
                style={active ? { background: 'color-mix(in srgb, var(--accent) 14%, transparent)' } : undefined}
              >
                {tp} <span className="text-(--text-dim)">{t('inventory.waterline', { standalone: c.standalone, reply: c.reply })}</span>
              </button>
            );
          })}
        </div>
      )}

      {error && <p className="px-3 py-2 text-(--crit)">{error}</p>}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {data.items.length === 0 && !error && (
          <p className="px-1 py-3 text-(--text-dim)">{t('inventory.empty')}</p>
        )}
        {data.items.map((it) => (
          <ItemRow key={it.id} item={it} backend={backend} onChanged={() => setReloadNonce((n) => n + 1)} />
        ))}
      </div>
    </div>
  );
}

function StanceChip({ stance }: { stance: string }) {
  const { t } = useI18n();
  const known = STANCE_COLOR[stance] !== undefined;
  const color = STANCE_COLOR[stance] ?? 'var(--text-dim)';
  return (
    <span className="px-1 rounded text-[10px] border" style={{ color, borderColor: color }}>
      {known ? t(`inventory.stance.${stance}`) : stance}
    </span>
  );
}

/** 令牌色小徽章（accent/warn/crit/neutral），保留原有边框+文字同色观感。 */
function TagChip({ color, title, children }: { color?: string; title?: string; children: React.ReactNode }) {
  const c = color ?? 'var(--text-dim)';
  return (
    <span className="px-1 rounded text-[10px] border" style={{ color: c, borderColor: c }} title={title}>
      {children}
    </span>
  );
}

function ItemRow({ item, backend, onChanged }: { item: InventoryItemView; backend: string; onChanged: () => void }) {
  const { t } = useI18n();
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
      if (!r.ok) throw new Error(r.status === 503 ? t('inventory.simOffline') : t('inventory.backendError', { status: r.status }));
      onChanged();
    } catch (e) {
      setReviveErr(String(e instanceof Error ? e.message : e));
    } finally {
      setReviving(false);
    }
  }

  return (
    <div className={`px-3 py-2 border border-(--border) rounded-[10px] bg-(--surface) ${item.retired ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-(--text-dim)">#{item.id}</span>
        <TagChip>{item.topic}</TagChip>
        <TagChip>{item.shape === 'standalone' ? t('inventory.shape.standalone') : t('inventory.shape.reply')}</TagChip>
        {item.ownerHandle ? (
          <TagChip color="var(--accent)" title={t('inventory.owner.title')}>@{item.ownerHandle}</TagChip>
        ) : (
          item.kind === 'loose' && <TagChip title={t('inventory.masterless.title')}>{t('inventory.masterless')}</TagChip>
        )}
        {item.kind === 'package' && <TagChip color="var(--warn)">{t('inventory.kind.package')}</TagChip>}
        {item.kind === 'package' && !item.ownerHandle && item.pkg?.newPersona && (
          <TagChip color="var(--warn)" title={item.pkg.newPersona.sketch}>{t('inventory.newPersona')}</TagChip>
        )}
        <StanceChip stance={item.stance} />
        {item.genre && <span className="text-(--text-dim) text-[10px]">{item.genre}</span>}
        {item.lifespan === 'topical' && <span className="text-(--text-dim) text-[10px]">{t('inventory.topical')}</span>}
        {item.retired ? <span className="text-(--crit) text-[10px]">{t('inventory.retired')}</span> : null}
        {item.retired ? (
          <Button
            size="sm"
            variant="ghost"
            icon="ri-refresh-line"
            disabled={reviving}
            title={t('inventory.revive.title')}
            onClick={() => void revive()}
          >
            {reviving ? t('inventory.reviving') : t('inventory.revive')}
          </Button>
        ) : null}
        {reviveErr && <span className="text-(--crit) text-[10px]">{reviveErr}</span>}
        <span className="ml-auto text-(--text-dim) tabular-nums">
          {t('inventory.meta', { n: item.usedCount, time: formatSimTime(item.createdAtSim) })}
        </span>
      </div>
      <div className="mt-0.5 whitespace-pre-wrap break-words">{item.text}</div>
      {item.pkg?.replies?.length ? (
        <button onClick={() => setOpen((v) => !v)} className="mt-1 text-(--text-dim) hover:text-(--accent) cursor-pointer transition-colors">
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('inventory.replyTree', { n: countNodes(item.pkg) - 1 })}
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
  const { t } = useI18n();
  return (
    <div className="mt-1 space-y-1" style={{ marginLeft: depth * 14 }}>
      {nodes.map((n, i) => (
        <div key={i}>
          <div className="border border-(--border) rounded-[10px] px-2 py-1 bg-(--surface)">
            <StanceChip stance={n.stance} />{' '}
            {n.speaker && <TagChip color="var(--accent)">@{n.speaker}</TagChip>}
            {n.newPersona && <TagChip color="var(--warn)" title={n.newPersona.sketch}>{t('inventory.newPersona')}</TagChip>}{' '}
            <span className="whitespace-pre-wrap break-words">{n.text}</span>
          </div>
          {n.replies?.length ? <PackageTree nodes={n.replies} depth={depth + 1} /> : null}
        </div>
      ))}
    </div>
  );
}
