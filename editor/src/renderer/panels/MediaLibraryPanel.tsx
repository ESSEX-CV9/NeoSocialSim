import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PanelProps } from './types.js';
import { mediaFileUrl } from './npc/ui.js';
import { infoOn } from '../state/info-store.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 世界级媒体库面板（docs/editor-current-state.md 缺口清单）：全世界的媒体聚合浏览——
 * 谁的号存了什么图/视频、来源、alt、体积。账号级图库在 NPC 设计器媒体页签（可管理）；
 * 这里是跨账号的只读总览 + 按账号/类型筛选。数据经编辑器后端代理 admin 聚合端点。
 */

interface WorldMediaItem {
  id: number;
  type: string;
  storage: string | null;
  width: number | null;
  height: number | null;
  alt: string | null;
  source: string;
  sizeBytes: number;
  createdAt: number;
  owner: { id: number; handle: string; displayName: string };
}

const fmtSize = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

export function MediaLibraryPanel(_props: PanelProps) {
  const backend = window.editor.backendUrl;
  const [worldId, setWorldId] = useState<string | null>(null);
  const [items, setItems] = useState<WorldMediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [type, setType] = useState<'' | 'image' | 'video'>('');
  const [ownerId, setOwnerId] = useState<number | ''>('');
  const [sel, setSel] = useState<WorldMediaItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const fetchPage = useCallback(
    async (beforeId?: number): Promise<void> => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: '60' });
        if (beforeId !== undefined) qs.set('beforeId', String(beforeId));
        if (type) qs.set('type', type);
        if (ownerId !== '') qs.set('ownerId', String(ownerId));
        const r = await fetch(`${backend}/api/world-media?${qs}`);
        if (!r.ok) throw new Error(`backend ${r.status}`);
        const d = (await r.json()) as { items: WorldMediaItem[]; nextCursor: number | null; total: number };
        setItems((prev) => (beforeId === undefined ? d.items : [...prev, ...d.items]));
        setNextCursor(d.nextCursor);
        setTotal(d.total);
        setErr(null);
      } catch (e) {
        setErr(String(e instanceof Error ? e.message : e));
      } finally {
        setLoading(false);
      }
    },
    [backend, type, ownerId],
  );

  // 活动世界 id（拼文件代理 URL 用）。
  useEffect(() => {
    void fetch(`${backend}/api/worlds/active`)
      .then((r) => r.json())
      .then((w) => setWorldId((w as { meta?: { id?: string } }).meta?.id ?? null))
      .catch(() => {});
  }, [backend]);

  useEffect(() => {
    setSel(null);
    void fetchPage();
  }, [fetchPage]);

  // 账号筛选选项：从已加载条目聚合（世界媒体的所有者集合本来就小）。
  const owners = useMemo(() => {
    const m = new Map<number, { id: number; handle: string; displayName: string }>();
    for (const it of items) m.set(it.owner.id, it.owner);
    return [...m.values()].sort((a, b) => a.handle.localeCompare(b.handle));
  }, [items]);

  const select = 'bg-(--chip) border border-(--border) rounded px-1.5 py-0.5 text-xs outline-none cursor-pointer';

  return (
    <div className="flex h-full min-h-0 text-(--text)">
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
          <i className="ri-image-2-line text-(--blue)" />
          <span className="font-semibold">媒体库</span>
          <span className="text-(--dim)">{items.length} / {total}</span>
          <select value={type} onChange={(e) => setType(e.target.value as '' | 'image' | 'video')} className={select} {...infoOn('按媒体类型筛选。')}>
            <option value="">全部类型</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
          </select>
          <select
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value === '' ? '' : Number(e.target.value))}
            className={select}
            {...infoOn('按所属账号筛选——每个媒体归一个账号所有（发帖挂图/私信/头像用它自己库里的）。')}
          >
            <option value="">全部账号</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>{o.displayName} @{o.handle}</option>
            ))}
          </select>
          <button onClick={() => void fetchPage()} className="ml-auto px-1.5 py-0.5 rounded border border-(--border) bg-(--chip) cursor-pointer hover:bg-[#2a2e33]">
            <i className="ri-refresh-line" /> 刷新
          </button>
        </div>

        {err && <p className="px-3 py-1.5 text-(--pink) text-xs">{err}</p>}

        <div className="flex-1 overflow-y-auto p-3">
          {items.length === 0 && !loading && (
            <p className="text-(--dim) text-xs">
              这个世界还没有媒体。媒体随使用自然入库：角色发图帖、搜图存入、设头像横幅都会出现在这里；单个账号的图库在「建角色 → 媒体」页签管理。
            </p>
          )}
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))' }}>
            {items.map((m) => (
              <button
                key={m.id}
                onClick={() => setSel(m)}
                className={`relative rounded-lg overflow-hidden border bg-(--chip) cursor-pointer text-left ${sel?.id === m.id ? 'border-(--blue)' : 'border-(--border) hover:border-(--dim)'}`}
              >
                {m.type === 'image' ? (
                  <img src={mediaFileUrl(m.id, worldId)} alt={m.alt ?? ''} loading="lazy" className="w-full h-24 object-cover" />
                ) : (
                  <div className="w-full h-24 flex items-center justify-center text-(--dim)">
                    <i className="ri-film-line text-2xl" />
                  </div>
                )}
                <div className="px-1.5 py-1 text-[10px] text-(--dim) truncate">@{m.owner.handle}</div>
              </button>
            ))}
          </div>
          {nextCursor !== null && (
            <button
              onClick={() => void fetchPage(nextCursor)}
              disabled={loading}
              className="mt-3 w-full py-1.5 rounded border border-(--border) text-xs text-(--dim) cursor-pointer hover:text-(--text) disabled:opacity-40"
            >
              {loading ? '加载中…' : '加载更早的媒体'}
            </button>
          )}
        </div>
      </div>

      {/* 右：选中媒体详情 */}
      {sel && (
        <aside className="w-64 shrink-0 border-l border-(--border) bg-(--panel2) overflow-y-auto p-3 text-xs flex flex-col gap-2">
          {sel.type === 'image' ? (
            <img src={mediaFileUrl(sel.id, worldId)} alt={sel.alt ?? ''} className="w-full rounded-lg border border-(--border)" />
          ) : (
            <div className="w-full h-32 flex items-center justify-center rounded-lg border border-(--border) text-(--dim)">
              <i className="ri-film-line text-3xl" />
            </div>
          )}
          <div className="flex flex-col gap-1 text-[11px]">
            <div><span className="text-(--dim)">所属：</span>{sel.owner.displayName} <span className="text-(--dim)">@{sel.owner.handle}</span></div>
            <div><span className="text-(--dim)">类型：</span>{sel.type}{sel.storage === 'stream' ? '（流式引用）' : ''}</div>
            {sel.width != null && sel.height != null && <div><span className="text-(--dim)">尺寸：</span>{sel.width} × {sel.height}</div>}
            <div><span className="text-(--dim)">体积：</span>{fmtSize(sel.sizeBytes)}</div>
            <div><span className="text-(--dim)">来源：</span>{sel.source}</div>
            <div><span className="text-(--dim)">入库：</span>{formatSimTime(sel.createdAt)}</div>
            {sel.alt && <div className="mt-1 leading-relaxed"><span className="text-(--dim)">描述：</span>{sel.alt}</div>}
          </div>
          <p className="text-[10px] text-(--dim) mt-auto leading-relaxed">改替代文字/删除在「建角色 → 媒体」页签（该账号自己的图库）。</p>
        </aside>
      )}
    </div>
  );
}
