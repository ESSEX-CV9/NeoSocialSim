import { useEffect, useState } from 'react';
import type { GmStatusResponse, LifeIntent, LifeLineEntry, NarrativeEvent } from '@socialsim/shared';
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
  /** 意向绑定的生活线标题（lineId 解析所得；界面显示标题、不露内部 id）。 */
  lineTitle?: string;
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
    // 绑定生活线的意向：解析出线的标题供显示（内部 latin id 不露给作者）。
    const lineTitle = intent.lineId
      ? data.lifelines.find((l) => l.userId === userId && l.entry.id === intent.lineId)?.entry.title
      : undefined;
    items.push({
      key: `i:${userId}:${intent.id}`,
      lane,
      from: intent.dueAt,
      to: intent.dueAt,
      kind: 'intent',
      label: intent.note,
      intent,
      ...(lineTitle ? { lineTitle } : {}),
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
      ...(ev?.source ? { source: ev.source } : {}),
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

/** 剧情推演结果（控制口 /story/run 的响应形态）。 */
interface StoryRunResult {
  ok?: boolean;
  applied?: string[];
  summary?: string;
  error?: string;
}

/**
 * 「排一段剧情」对话框：作者给一段引导语（可空），让剧情 agent 读世界近况写旁白事件、
 * 建/调一时话题（设计 docs/llm-layer/m5-story-agent.md）。跑在模拟器进程里（控制口），模拟器没跑给离线提示；
 * 一次运行可能要几分钟（含研究助理翻旧帖），完整过程记进「Agent 记录」可回放。
 */
export function StoryRunDialog({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<StoryRunResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const backend = window.editor.backendUrl;

  async function run(): Promise<void> {
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const r = await fetch(`${backend}/api/story/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(guidance.trim() ? { guidance: guidance.trim() } : {}),
      });
      const j = (await r.json()) as StoryRunResult;
      if (r.status === 503) setErr('模拟器没在跑——先 npm run dev:simulator');
      else if (!r.ok || j.error) setErr(j.error ?? `剧情推演失败（${r.status}）`);
      else {
        setResult(j);
        onDone();
      }
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={overlayCls} onMouseDown={busy ? undefined : onClose}>
      <div className={cardCls} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 mb-2">
          <i className="ri-clapperboard-line text-(--amber)" />
          <span className="font-semibold text-sm">排一段剧情</span>
        </div>
        <p className="text-(--dim) mb-2 leading-relaxed">
          让剧情推演读世界近况（旁白、话题、各角色在忙什么），编排接下来发生的事：写旁白事件，值得上热搜的顺手建成话题（连档案一起）。
          产出都会出现在这条轴上，你随时可改可删。
        </p>
        <label className="block mb-3">
          <div className="text-(--dim) mb-0.5">引导语（可空 = 让它自由发挥）</div>
          <textarea
            className={`${inputCls} h-20 resize-y`}
            value={guidance}
            onChange={(e) => setGuidance(e.target.value)}
            placeholder="例：接下来一周给数码圈排点事"
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {busy && (
          <p className="text-(--blue) mb-2">
            <i className="ri-loader-4-line inline-block animate-spin mr-1" />
            推演中……可能要几分钟（它会翻旧帖做研究）。完整过程随后可在「Agent 记录」回放。
          </p>
        )}
        {err && <p className="text-(--pink) mb-2">{err}</p>}
        {result && (
          <div className="mb-2 border border-(--border) rounded-md p-2 bg-(--chip)">
            <div className="text-(--text) font-semibold mb-1">本次编排</div>
            {result.applied?.length ? (
              <ul className="list-disc pl-4 text-(--text) space-y-0.5">
                {result.applied.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            ) : (
              <p className="text-(--dim)">没有落任何操作（它判断世界最近很平静也是合法结果）。</p>
            )}
            {result.summary && <p className="text-(--dim) mt-1.5 whitespace-pre-wrap">{result.summary}</p>}
          </div>
        )}
        <div className="flex items-center gap-2">
          <button onClick={() => void run()} disabled={busy} className={`${btnCls} border-(--amber) text-(--amber) hover:bg-[#3a2f14] disabled:opacity-50`}>
            {result ? '再排一段' : '开始推演'}
          </button>
          <button onClick={onClose} disabled={busy} className={`${btnCls} border-(--border) text-(--dim) hover:bg-[#22262b] disabled:opacity-50`}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

// 生活线/意向的只读详情弹窗已退役：剧情块点击设跨面板选中态，显示与编辑都在检视器（story-inspector.tsx）。

// ─── 自动导演（GM 导演层，docs/llm-layer/m5-gm-director.md）───

const TRIGGER_LABEL: Record<string, string> = { manual: '手动', cadence: '节律', event: '事件到点', humanPost: '真人帖起势' };

/**
 * 「自动导演」区（剧情维度左栏）：开关 + 长期导演方针（写世界文件 gm.json，模拟器现读即生效）
 * + 运行状态行（今日次数/上次自动运行/下次节律预计，经模拟器控制口；没跑显示离线，配置仍可改）。
 */
export function AutoDirectorSection() {
  const backend = window.editor.backendUrl;
  const [enabled, setEnabled] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [savedGuidance, setSavedGuidance] = useState('');
  const [status, setStatus] = useState<GmStatusResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function loadStatus(): Promise<void> {
    try {
      const r = await fetch(`${backend}/api/gm-status`);
      if (!r.ok) { setOffline(true); setStatus(null); return; }
      setOffline(false);
      setStatus((await r.json()) as GmStatusResponse);
    } catch {
      setOffline(true);
      setStatus(null);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch(`${backend}/api/gm-config`);
        if (r.ok) {
          const j = (await r.json()) as { enabled?: boolean; standingGuidance?: string };
          setEnabled(j.enabled === true);
          setGuidance(j.standingGuidance ?? '');
          setSavedGuidance(j.standingGuidance ?? '');
        }
      } catch { /* 后端不可达时空态 */ }
    })();
    void loadStatus();
    const t = setInterval(() => void loadStatus(), 15_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(next: { enabled?: boolean; standingGuidance?: string }): Promise<void> {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`${backend}/api/gm-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next.enabled ?? enabled, standingGuidance: next.standingGuidance ?? guidance }),
      });
      const j = (await r.json()) as { enabled?: boolean; standingGuidance?: string; error?: string };
      if (!r.ok || j.error) { setErr(j.error ?? `保存失败（${r.status}）`); return; }
      setEnabled(j.enabled === true);
      setGuidance(j.standingGuidance ?? '');
      setSavedGuidance(j.standingGuidance ?? '');
      void loadStatus();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  const dirty = guidance.trim() !== savedGuidance;
  return (
    <div className="border-t border-(--border) pt-2 mt-1 flex flex-col gap-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-semibold text-(--text)">自动导演</span>
        <button
          onClick={() => void save({ enabled: !enabled })}
          disabled={busy}
          title="开着时，模拟器会定期替你按一次「排一段剧情」：世界里每过一段时间跑一次，预埋的旁白事件到点也跑一次。关掉只停自动，手动按钮照常。"
          className={`ml-auto px-2 py-0.5 rounded border cursor-pointer disabled:opacity-50 ${
            enabled ? 'border-(--amber) text-(--amber) bg-[#3a2f14]' : 'border-(--border) text-(--dim) hover:bg-[#22262b]'
          }`}
        >
          {enabled ? '开' : '关'}
        </button>
      </div>
      <label className="block">
        <div className="mb-0.5">长期导演方针</div>
        <textarea
          className="w-full bg-(--chip) border border-(--border) rounded px-2 py-1 outline-none focus:border-(--blue) h-16 resize-y text-[11px]"
          value={guidance}
          onChange={(e) => setGuidance(e.target.value)}
          placeholder="例：日常向为主，大事一个月一件就够；多排数码圈的事"
          title="每次剧情推演（自动与手动）都会先看这句话；本次引导语优先于它。"
          spellCheck={false}
          disabled={busy}
        />
      </label>
      {dirty && (
        <button
          onClick={() => void save({})}
          disabled={busy}
          className="self-start px-2 py-0.5 rounded border border-(--blue) text-(--blue) hover:bg-[#14273a] cursor-pointer disabled:opacity-50"
        >
          保存方针
        </button>
      )}
      {err && <p className="text-(--pink)">{err}</p>}
      {offline ? (
        <p className="leading-relaxed">模拟器没在跑——运行状态不可用；开关与方针仍可改，存盘即生效。</p>
      ) : status ? (
        <div className="leading-relaxed">
          <div>今日已自动跑 <span className="text-(--text)">{status.todayRuns}</span>/{status.dailyMaxRuns} 次</div>
          {status.lastAutoRun ? (
            <div title={status.lastAutoRun.summary}>
              上次自动：{formatSimTime(status.lastAutoRun.atSim)}（{TRIGGER_LABEL[status.lastAutoRun.trigger] ?? status.lastAutoRun.trigger}）
              <span className="block truncate text-(--text)">{status.lastAutoRun.summary}</span>
            </div>
          ) : (
            <div>还没有自动运行过</div>
          )}
          {status.enabled && status.nextCadenceAtSim !== null && (
            <div>下次节律预计：{formatSimTime(status.nextCadenceAtSim)}（世界时间；事件到点会提前）</div>
          )}
        </div>
      ) : null}
    </div>
  );
}
