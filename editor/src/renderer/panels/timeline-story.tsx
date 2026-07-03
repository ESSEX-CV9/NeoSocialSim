import { useState } from 'react';
import type { LifeIntent, LifeLineEntry, NarrativeEvent } from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';

/**
 * 时间轴「剧情」维度（设计 docs/llm-layer/m5-context-assembly.md §9）：纵轴从"按账号"切到剧情——
 * 轨道 = 旁白一行 + 每个有生活线的角色一行；块 = 旁白事件（作者可在轴上新增/编辑，写回
 * narrative.yaml）+ 生活线条目（横条 = 开始→最近更新；点开看详情，运行态手改在 NPC 设计器）
 * + 播放线右侧的发帖意向块（她排的待发计划，样式区别于已发内容）。
 * 本文件承载剧情维度的取数/条目/堆叠/渲染/对话框；轴机械（窗口/缩放/滚动/播放头）复用时间轴面板。
 */

export const NARRATIVE_LANE = '__narrative__';

export interface StoryData {
  narrative: NarrativeEvent[];
  lifelines: Array<{ userId: string; entry: LifeLineEntry }>;
  intents: Array<{ userId: string; intent: LifeIntent }>;
}

export async function fetchStory(backend: string): Promise<StoryData> {
  const [n, l, i] = await Promise.all([
    fetch(`${backend}/api/narrative`).then((r) => (r.ok ? r.json() : { events: [] })) as Promise<{ events: NarrativeEvent[] }>,
    fetch(`${backend}/api/lifelines?includeArchived=1`).then((r) => (r.ok ? r.json() : { lines: [] })) as Promise<{ lines: StoryData['lifelines'] }>,
    fetch(`${backend}/api/life-intents`).then((r) => (r.ok ? r.json() : { intents: [] })) as Promise<{ intents: StoryData['intents'] }>,
  ]);
  return { narrative: n.events ?? [], lifelines: l.lines ?? [], intents: i.intents ?? [] };
}

export interface StoryItem {
  key: string;
  lane: string;
  from: number;
  /** 有跨度的条目（生活线/带 endsAt 的旁白）；点状条目与 from 相同。 */
  to: number;
  kind: 'narrative' | 'line' | 'archived' | 'intent';
  label: string;
  narrative?: NarrativeEvent;
  entry?: LifeLineEntry;
  intent?: LifeIntent;
}

/** 把三类数据摊成轴上条目。idToHandle：userId → handle（roster 映射；没映射上的用 userId 顶）。 */
export function buildStoryItems(data: StoryData, idToHandle: Map<string, string>): StoryItem[] {
  const items: StoryItem[] = [];
  for (const ev of data.narrative) {
    items.push({
      key: `n:${ev.id}`,
      lane: NARRATIVE_LANE,
      from: ev.startsAt,
      to: ev.endsAt ?? ev.startsAt,
      kind: 'narrative',
      label: ev.title,
      narrative: ev,
    });
  }
  for (const { userId, entry } of data.lifelines) {
    const lane = idToHandle.get(userId) ?? userId;
    items.push({
      key: `l:${userId}:${entry.id}`,
      lane,
      from: entry.startedAt,
      to: Math.max(entry.startedAt, entry.archived ? entry.archivedAt ?? entry.updatedAt : entry.updatedAt),
      kind: entry.archived ? 'archived' : 'line',
      label: entry.title,
      entry,
    });
  }
  for (const { userId, intent } of data.intents) {
    const lane = idToHandle.get(userId) ?? userId;
    items.push({
      key: `i:${userId}:${intent.id}`,
      lane,
      from: intent.dueAt,
      to: intent.dueAt,
      kind: 'intent',
      label: intent.note,
      intent,
    });
  }
  return items;
}

/** 剧情轨道：旁白置顶，其余按 handle 排序（只列有条目的角色）。 */
export function storyLanes(items: StoryItem[]): string[] {
  const hs = [...new Set(items.filter((x) => x.lane !== NARRATIVE_LANE).map((x) => x.lane))].sort();
  return [NARRATIVE_LANE, ...hs];
}

const SUBROW_H = 26;
const LANE_PAD = 8;
const LANE_MIN_H = 46;
const RULER_H = 26;
const MIN_SPAN_W = 60;

export interface StoryLayout {
  place: Map<string, { laneIdx: number; subRow: number }>;
  laneHeights: number[];
  laneTops: number[];
  laneRowCounts: number[];
  totalHeight: number;
}

export function itemWidth(x: StoryItem, pxPerMin: number): number {
  const span = ((x.to - x.from) / 60_000) * pxPerMin;
  const byLabel = Math.min(230, x.label.length * 12 + 24);
  return Math.max(MIN_SPAN_W, span, x.kind === 'intent' ? byLabel : Math.min(byLabel, Math.max(span, MIN_SPAN_W)));
}

/** 剧情条目的子行堆叠（同 computeLayout 思路，但宽度按真实跨度）。 */
export function computeStoryLayout(items: StoryItem[], lanes: string[], stackOrigin: number, pxPerMin: number): StoryLayout {
  const ax = (t: number): number => ((t - stackOrigin) / 60_000) * pxPerMin;
  const byLane = new Map<string, StoryItem[]>(lanes.map((l) => [l, []]));
  for (const x of items) byLane.get(x.lane)?.push(x);
  const place = new Map<string, { laneIdx: number; subRow: number }>();
  const laneHeights: number[] = [];
  const laneRowCounts: number[] = [];
  for (let i = 0; i < lanes.length; i++) {
    const arr = byLane.get(lanes[i]!)!.slice().sort((a, b) => a.from - b.from);
    const rowsEnd: number[] = [];
    for (const x of arr) {
      const lx = ax(x.from);
      let row = rowsEnd.findIndex((end) => lx >= end);
      if (row === -1) {
        row = rowsEnd.length;
        rowsEnd.push(0);
      }
      rowsEnd[row] = lx + itemWidth(x, pxPerMin) + 6;
      place.set(x.key, { laneIdx: i, subRow: row });
    }
    const rowCount = Math.max(1, rowsEnd.length);
    laneRowCounts.push(rowCount);
    laneHeights.push(Math.max(LANE_MIN_H, rowCount * SUBROW_H + LANE_PAD));
  }
  const laneTops: number[] = [];
  let y = RULER_H;
  for (let i = 0; i < lanes.length; i++) {
    laneTops.push(y);
    y += laneHeights[i]!;
  }
  return { place, laneHeights, laneTops, laneRowCounts, totalHeight: y };
}

/** 剧情块配色：旁白=琥珀、进行中生活线=蓝、私密=紫、归档=灰、意向=虚线蓝。 */
export function storyItemStyle(x: StoryItem, isFuture: boolean): React.CSSProperties {
  const base: React.CSSProperties = {};
  if (x.kind === 'narrative') {
    base.background = isFuture ? 'transparent' : '#3a2f14';
    base.border = `1px ${isFuture ? 'dashed' : 'solid'} var(--amber)`;
    base.color = 'var(--amber)';
  } else if (x.kind === 'intent') {
    base.background = 'transparent';
    base.border = '1px dashed var(--blue)';
    base.color = 'var(--blue)';
  } else if (x.kind === 'archived') {
    base.background = '#2b2f35';
    base.color = '#9aa2ab';
  } else if (x.entry?.visibility === 'private') {
    base.background = '#2c2340';
    base.border = '1px solid #7e6bd6';
    base.color = '#c9bef5';
  } else {
    base.background = '#173a5c';
    base.border = '1px solid var(--blue)';
    base.color = '#bcd9f7';
  }
  return base;
}

// ─── 对话框（自绘浮层，禁原生弹窗）───

const overlayCls = 'fixed inset-0 z-50 bg-black/50 flex items-start justify-center pt-10';
const cardCls = 'w-130 max-w-[92vw] max-h-[80vh] overflow-y-auto bg-(--panel) border border-(--border) rounded-lg p-4 text-xs text-(--text)';
const inputCls = 'w-full bg-(--chip) border border-(--border) rounded px-2 py-1 outline-none focus:border-(--blue)';
const btnCls = 'px-2.5 py-1 rounded border cursor-pointer';

/** 旁白事件编辑对话框（新建/编辑/删除，保存即整文件替换写回 narrative.yaml）。 */
export function NarrativeDialog({
  ev,
  defaultStart,
  onSave,
  onDelete,
  onClose,
}: {
  ev: NarrativeEvent | null;
  defaultStart: number;
  onSave: (next: NarrativeEvent) => void;
  onDelete?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [id, setId] = useState(ev?.id ?? '');
  const [title, setTitle] = useState(ev?.title ?? '');
  const [text, setText] = useState(ev?.text ?? '');
  const [startsAt, setStartsAt] = useState(formatSimTime(ev?.startsAt ?? defaultStart));
  const [endsAt, setEndsAt] = useState(ev?.endsAt !== undefined ? formatSimTime(ev.endsAt) : '');
  const [involves, setInvolves] = useState((ev?.involves ?? []).join(', '));
  const [err, setErr] = useState<string | null>(null);

  function parseT(s: string): number | null {
    const t = Date.parse(s.trim());
    return Number.isNaN(t) ? null : t;
  }
  function save(): void {
    const s = parseT(startsAt);
    if (!id.trim() || !title.trim() || !text.trim()) { setErr('id / 标题 / 叙述都要填'); return; }
    if (s === null) { setErr('开始时间格式不对（例 2026-07-10 20:00）'); return; }
    const e2 = endsAt.trim() ? parseT(endsAt) : null;
    if (endsAt.trim() && e2 === null) { setErr('结束时间格式不对'); return; }
    const inv = involves.split(/[,，\s]+/).map((x) => x.trim().replace(/^@/, '')).filter(Boolean);
    onSave({
      id: id.trim(),
      title: title.trim(),
      text: text.trim(),
      startsAt: s,
      ...(e2 !== null ? { endsAt: e2 } : {}),
      ...(inv.length ? { involves: inv } : {}),
    });
  }

  return (
    <div className={overlayCls} onMouseDown={onClose}>
      <div className={cardCls} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 mb-3">
          <i className="ri-film-line text-(--amber)" />
          <span className="font-semibold text-sm">{ev ? '编辑旁白事件' : '新增旁白事件'}</span>
          <span className="text-(--dim)">世界正在发生的事——角色不会直接读到原文，只会经生活线推演以自己的视角"听说"它</span>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <label className="col-span-1">
            <div className="text-(--dim) mb-0.5">id（建后当它的名字用）</div>
            <input className={inputCls} value={id} onChange={(e) => setId(e.target.value)} disabled={!!ev} spellCheck={false} />
          </label>
          <label className="col-span-1">
            <div className="text-(--dim) mb-0.5">标题</div>
            <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
          </label>
        </div>
        <label className="block mb-2">
          <div className="text-(--dim) mb-0.5">叙述（写满：这件事是什么、进展如何、公众怎么议论）</div>
          <textarea className={`${inputCls} h-28 resize-y`} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
        </label>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <label>
            <div className="text-(--dim) mb-0.5">进入公开阶段（此前对一切角色不可见）</div>
            <input className={inputCls} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} spellCheck={false} />
          </label>
          <label>
            <div className="text-(--dim) mb-0.5">事过境迁于（可空=一直有效）</div>
            <input className={inputCls} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} placeholder="2026-07-20 00:00" spellCheck={false} />
          </label>
        </div>
        <label className="block mb-3">
          <div className="text-(--dim) mb-0.5">波及哪些角色（handle，逗号分隔；空=全员可闻）</div>
          <input className={inputCls} value={involves} onChange={(e) => setInvolves(e.target.value)} placeholder="aeri_cos, kira_photo" spellCheck={false} />
        </label>
        {err && <p className="text-(--pink) mb-2">{err}</p>}
        <div className="flex items-center gap-2">
          <button onClick={save} className={`${btnCls} border-(--blue) text-(--blue) hover:bg-[#14273a]`}>保存</button>
          <button onClick={onClose} className={`${btnCls} border-(--border) text-(--dim) hover:bg-[#22262b]`}>取消</button>
          {ev && onDelete && (
            <button onClick={onDelete} className={`${btnCls} ml-auto border-(--pink) text-(--pink) hover:bg-[#33161f]`}>删除此事件</button>
          )}
        </div>
      </div>
    </div>
  );
}

/** 生活线/意向的只读详情（运行态手改在 NPC 设计器的「生活线」页签）。 */
export function StoryDetailDialog({ item, laneName, onClose }: { item: StoryItem; laneName: string; onClose: () => void }) {
  const e = item.entry;
  const i = item.intent;
  return (
    <div className={overlayCls} onMouseDown={onClose}>
      <div className={cardCls} onMouseDown={(ev) => ev.stopPropagation()}>
        <div className="flex items-center gap-2 mb-2">
          <i className={i ? 'ri-alarm-line text-(--blue)' : 'ri-seedling-line text-(--blue)'} />
          <span className="font-semibold text-sm">{item.label}</span>
          <span className="text-(--dim)">{laneName}</span>
        </div>
        {e && (
          <div className="space-y-2">
            <p className="text-(--dim)">
              {e.visibility === 'private' ? '未公开的私事 · ' : ''}
              {e.archived ? `已完结（${formatSimTime(e.archivedAt ?? e.updatedAt)}）` : '进行中'} · 自 {formatSimTime(e.startedAt)} · 更新于 {formatSimTime(e.updatedAt)}
            </p>
            <p className="whitespace-pre-wrap leading-relaxed">{e.status}</p>
            {e.archiveSummary && <p className="text-(--dim)">一行索引：{e.archiveSummary}</p>}
            {e.media?.length ? (
              <div className="text-(--dim)">
                关联素材：{e.media.map((m, k) => <span key={k} className="mr-2">{m.note ?? m.url ?? m.mediaId}</span>)}
              </div>
            ) : null}
            <p className="text-(--dim)">运行态手改在「NPC 设计器 → 生活线」页签。</p>
          </div>
        )}
        {i && (
          <div className="space-y-2">
            <p className="text-(--dim)">角色自排的待发计划 · 预计 {formatSimTime(i.dueAt)}{i.lineId ? ` · 关于「${i.lineId}」` : ''}</p>
            <p className="whitespace-pre-wrap">{i.note}</p>
            <p className="text-(--dim)">到点会唤起该角色的发帖回合；是否发、怎么发由角色当场决定。</p>
          </div>
        )}
        <div className="mt-3">
          <button onClick={onClose} className={`${btnCls} border-(--border) text-(--dim) hover:bg-[#22262b]`}>关闭</button>
        </div>
      </div>
    </div>
  );
}
