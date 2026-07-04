import { useEffect, useRef, useState } from 'react';
import { api, base, mediaFileUrl, mediaPreviewUrl, type MediaItem } from './ui.js';
import { btn, btnPrimary, input } from '../../ui.js';

/**
 * NPC 媒体库：浏览该账号名下的图（owner=该号），两种加图方式——本地上传 / 关键字搜图存入；
 * 任意库内图可设为头像/横幅。复用为两种模式：manage（媒体页全功能）/ picker（身份页挑头像/横幅的弹窗）。
 * 全部经编辑器后端代理（renderer 不直连社交站）：login-as 票据以该号身份操作媒体。
 */

interface SearchHit {
  url: string;
  preview: string;
  source: string;
  title: string;
  width: number;
  height: number;
}

export function MediaLibrary({
  userId,
  worldId,
  mode,
  onPick,
}: {
  userId: number;
  worldId: string | null;
  mode: 'manage' | 'picker';
  onPick?: (item: MediaItem) => void;
}) {
  const [tab, setTab] = useState<'lib' | 'search'>('lib');
  const [items, setItems] = useState<MediaItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [altEditing, setAltEditing] = useState<number | null>(null);
  const [altDraft, setAltDraft] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  async function loadLib(reset: boolean): Promise<void> {
    setLoading(true);
    try {
      const c = reset ? '' : cursor ?? '';
      const res = await api(`/api/npc/${userId}/media${c ? `?cursor=${encodeURIComponent(c)}` : ''}`, 'GET');
      const data = (await res.json().catch(() => ({}))) as { items?: MediaItem[]; nextCursor?: string | null };
      if (!res.ok) {
        setMsg('读取媒体库失败');
        return;
      }
      setItems((prev) => (reset ? data.items ?? [] : [...prev, ...(data.items ?? [])]));
      setCursor(data.nextCursor ?? null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadLib(true);
  }, [userId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function upload(file: File): Promise<void> {
    setMsg('上传中…');
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch(
        `${base()}/api/npc/${userId}/media/upload?filename=${encodeURIComponent(file.name)}&mime=${encodeURIComponent(file.type || 'application/octet-stream')}`,
        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf },
      );
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(`上传失败：${d.error ?? res.status}`);
        return;
      }
      setMsg('已上传');
      await loadLib(true);
    } catch (e) {
      setMsg(`上传失败：${String(e)}`);
    }
  }

  async function setAs(kind: 'avatar' | 'banner', mediaId: number): Promise<void> {
    setMsg(kind === 'avatar' ? '设为头像中…' : '设为横幅中…');
    const body = kind === 'avatar' ? { avatarMediaId: mediaId } : { bannerMediaId: mediaId };
    const res = await api(`/api/npc/${userId}/identity`, 'PATCH', body);
    setMsg(res.ok ? (kind === 'avatar' ? '已设为头像' : '已设为横幅') : `设置失败：${res.status}`);
  }

  async function saveAlt(mediaId: number): Promise<void> {
    const alt = altDraft.trim();
    const res = await api(`/api/npc/${userId}/media/${mediaId}/alt`, 'PATCH', { alt });
    if (!res.ok) {
      setMsg(`描述保存失败：${res.status}`);
      return;
    }
    setItems((prev) => prev.map((m) => (m.id === mediaId ? { ...m, alt: alt || null } : m)));
    setAltEditing(null);
    setMsg('描述已保存');
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-1 px-1 pb-2 shrink-0">
        <div className="flex rounded-lg overflow-hidden border border-(--border)">
          {(['lib', 'search'] as const).map((t) => (
            <button
              key={t}
              className={`px-2 py-1 text-xs cursor-pointer ${tab === t ? 'bg-(--blue) text-white' : 'bg-(--chip) text-(--text)'}`}
              onClick={() => setTab(t)}
            >
              {t === 'lib' ? '图库' : '搜图'}
            </button>
          ))}
        </div>
        {tab === 'lib' && (
          <>
            <button className={btn} onClick={() => fileRef.current?.click()}>
              <i className="ri-upload-2-line" /> 上传本地图
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
                e.target.value = '';
              }}
            />
            <button className={btn} onClick={() => void loadLib(true)} title="刷新">
              <i className="ri-refresh-line" />
            </button>
          </>
        )}
        {msg && <span className="text-(--dim) text-[11px] ml-1 truncate">{msg}</span>}
      </div>

      {tab === 'lib' ? (
        <div className="flex-1 overflow-y-auto min-h-0 px-1">
          {!items.length && !loading && <p className="text-(--dim) text-xs px-1 py-2">图库为空——上传本地图或去「搜图」存入。</p>}
          <div className="grid grid-cols-3 gap-2">
            {items.map((m) => (
              <div key={m.id} className="rounded-lg overflow-hidden border border-(--border) bg-(--chip)">
                <div className="relative group">
                  <img
                    src={mediaFileUrl(m.id, worldId)}
                    alt={m.alt ?? ''}
                    className={`w-full h-24 object-cover ${mode === 'picker' ? 'cursor-pointer' : ''}`}
                    onClick={() => mode === 'picker' && onPick?.(m)}
                  />
                  {mode === 'manage' && (
                    <div className="absolute inset-x-0 bottom-0 flex gap-1 p-1 bg-black/50 opacity-0 group-hover:opacity-100 transition">
                      <button className="text-[10px] px-1 py-0.5 rounded bg-(--blue) text-white cursor-pointer" onClick={() => void setAs('avatar', m.id)}>
                        头像
                      </button>
                      <button className="text-[10px] px-1 py-0.5 rounded bg-(--chip) text-(--text) cursor-pointer" onClick={() => void setAs('banner', m.id)}>
                        横幅
                      </button>
                    </div>
                  )}
                </div>
                {mode === 'manage' &&
                  (altEditing === m.id ? (
                    <input
                      className="w-full px-1 py-0.5 text-[10px] bg-(--bg) text-(--text) border-t border-(--border) outline-none"
                      value={altDraft}
                      autoFocus
                      placeholder="这张图是什么…"
                      onChange={(e) => setAltDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void saveAlt(m.id);
                        if (e.key === 'Escape') setAltEditing(null);
                      }}
                      onBlur={() => void saveAlt(m.id)}
                    />
                  ) : (
                    <button
                      className="w-full px-1 py-0.5 text-left text-[10px] truncate cursor-text border-t border-(--border) text-(--dim) hover:text-(--text)"
                      title={m.alt ?? '点击填写图片描述'}
                      onClick={() => {
                        setAltEditing(m.id);
                        setAltDraft(m.alt ?? '');
                      }}
                    >
                      {m.alt || '填写图片描述…'}
                    </button>
                  ))}
              </div>
            ))}
          </div>
          {cursor && (
            <button className={`${btn} w-full my-2`} disabled={loading} onClick={() => void loadLib(false)}>
              加载更多
            </button>
          )}
        </div>
      ) : (
        <SearchPane userId={userId} onSaved={() => { setTab('lib'); void loadLib(true); }} />
      )}
    </div>
  );
}

function SearchPane({ userId, onSaved }: { userId: number; onSaved: () => void }) {
  const [q, setQ] = useState('');
  const [sources, setSources] = useState<{ id: string; label?: string }[]>([]);
  const [source, setSource] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await api(`/api/npc/${userId}/media-search/sources`, 'GET');
      const data = (await res.json().catch(() => ({}))) as { sources?: { id: string; label?: string }[] };
      if (res.ok && Array.isArray(data.sources)) setSources(data.sources);
    })();
  }, [userId]);

  async function run(): Promise<void> {
    if (!q.trim()) return;
    setLoading(true);
    setMsg(null);
    try {
      const qp = new URLSearchParams({ q: q.trim() });
      if (source) qp.set('source', source);
      const res = await api(`/api/npc/${userId}/media-search?${qp.toString()}`, 'GET');
      const data = (await res.json().catch(() => ({}))) as { results?: SearchHit[]; error?: string };
      if (!res.ok) {
        setMsg(`搜索失败：${data.error ?? res.status}`);
        return;
      }
      setHits(data.results ?? []);
    } finally {
      setLoading(false);
    }
  }

  async function save(hit: SearchHit): Promise<void> {
    setMsg('存入图库中…');
    const res = await api(`/api/npc/${userId}/media/from-url`, 'POST', { url: hit.url, source: hit.source });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      setMsg(`存入失败：${d.error ?? res.status}`);
      return;
    }
    setMsg('已存入图库');
    onSaved();
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-1 px-1 pb-2 shrink-0">
        <input
          className={`${input} flex-1`}
          placeholder="关键词搜图（如 coser 某角色名）…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void run()}
        />
        {sources.length > 0 && (
          <select className={input} value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">全部源</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label ?? s.id}
              </option>
            ))}
          </select>
        )}
        <button className={btnPrimary} disabled={loading} onClick={() => void run()}>
          <i className="ri-search-line" /> 搜
        </button>
      </div>
      {msg && <p className="text-(--dim) text-[11px] px-1">{msg}</p>}
      <div className="flex-1 overflow-y-auto min-h-0 px-1">
        {hits === null && <p className="text-(--dim) text-xs px-1 py-2">输入关键词搜图，选中的图存入这个账号的图库。</p>}
        {hits !== null && !hits.length && <p className="text-(--dim) text-xs px-1 py-2">无结果。</p>}
        <div className="grid grid-cols-3 gap-2">
          {(hits ?? []).map((h, i) => (
            <button
              key={i}
              className="relative rounded-lg overflow-hidden border border-(--border) bg-(--chip) cursor-pointer hover:border-(--blue)"
              title={`${h.title || ''} (${h.source})\n点击存入图库`}
              onClick={() => void save(h)}
            >
              <img src={mediaPreviewUrl(h.preview)} alt="" className="w-full h-24 object-cover" />
              <span className="absolute top-0.5 right-0.5 text-[9px] px-1 rounded bg-black/60 text-white">{h.source}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MediaTab({ userId, worldId }: { userId: number; worldId: string | null }) {
  return (
    <div className="h-full min-h-0 p-2">
      <MediaLibrary userId={userId} worldId={worldId} mode="manage" />
    </div>
  );
}

/** 身份页挑头像/横幅用的弹窗：复用图库，选中即回调。 */
export function MediaPickerModal({
  userId,
  worldId,
  title,
  onPick,
  onClose,
}: {
  userId: number;
  worldId: string | null;
  title: string;
  onPick: (item: MediaItem) => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 grid place-items-center" onClick={onClose}>
      <div
        className="w-[680px] max-w-[90vw] h-[560px] max-h-[85vh] bg-(--bg) border border-(--border) rounded-xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center px-3 py-2 border-b border-(--border) shrink-0">
          <span className="text-sm">{title}</span>
          <button className={`${btn} ml-auto`} onClick={onClose}>
            <i className="ri-close-line" /> 关闭
          </button>
        </div>
        <div className="flex-1 min-h-0 p-2">
          <MediaLibrary userId={userId} worldId={worldId} mode="picker" onPick={(m) => { onPick(m); onClose(); }} />
        </div>
      </div>
    </div>
  );
}
