import { useEffect, useState } from 'react';
import { Button, Toggle, useI18n } from '@socialsim/ui';
import type { GmStatusResponse, LifeIntent, LifeLineEntry, NarrativeEvent } from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';
import { infoOn } from '../state/info-store.js';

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

/** 剧情块配色：旁白=琥珀(warn)、进行中生活线=蓝(accent)、私密=紫(c3)、归档=灰(card)、意向=虚线蓝。 */
export function storyItemStyle(x: StoryItem, isFuture: boolean): React.CSSProperties {
  const base: React.CSSProperties = {};
  if (x.kind === 'narrative') {
    base.background = isFuture ? 'transparent' : 'color-mix(in srgb, var(--warn) 20%, transparent)';
    base.border = `1px ${isFuture ? 'dashed' : 'solid'} var(--warn)`;
    base.color = 'var(--warn)';
  } else if (x.kind === 'intent') {
    base.background = 'transparent';
    base.border = '1px dashed var(--accent)';
    base.color = 'var(--accent)';
  } else if (x.kind === 'archived') {
    base.background = 'var(--card)';
    base.color = 'var(--text-dim)';
  } else if (x.entry?.visibility === 'private') {
    base.background = 'color-mix(in srgb, var(--c3) 22%, transparent)';
    base.border = '1px solid var(--c3)';
    base.color = 'var(--c3)';
  } else {
    base.background = 'color-mix(in srgb, var(--accent) 20%, transparent)';
    base.border = '1px solid var(--accent)';
    base.color = 'var(--accent)';
  }
  return base;
}

// ─── 对话框（自绘浮层，禁原生弹窗）───

const overlayCls = 'fixed inset-0 z-50 bg-black/50 flex items-start justify-center pt-10';
const cardCls = 'w-130 max-w-[92vw] max-h-[80vh] overflow-y-auto bg-(--surface) border border-(--border) rounded-lg p-4 text-xs text-(--text)';
const inputCls = 'ui-input w-full';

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
  const { t } = useI18n();

  function parseT(s: string): number | null {
    const t = Date.parse(s.trim());
    return Number.isNaN(t) ? null : t;
  }
  function save(): void {
    const s = parseT(startsAt);
    if (!id.trim() || !title.trim() || !text.trim()) { setErr(t('timeline.story.narr.errRequired')); return; }
    if (s === null) { setErr(t('timeline.story.narr.errStart')); return; }
    const e2 = endsAt.trim() ? parseT(endsAt) : null;
    if (endsAt.trim() && e2 === null) { setErr(t('timeline.story.narr.errEnd')); return; }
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
          <i className="ri-film-line text-(--warn)" />
          <span className="font-semibold text-sm">{ev ? t('timeline.story.narr.editTitle') : t('timeline.story.narr.newTitle')}</span>
          <span className="text-(--text-dim)">{t('timeline.story.narr.subtitle')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <label className="col-span-1">
            <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.idLabel')}</div>
            <input className={inputCls} value={id} onChange={(e) => setId(e.target.value)} disabled={!!ev} spellCheck={false} />
          </label>
          <label className="col-span-1">
            <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.titleLabel')}</div>
            <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
          </label>
        </div>
        <label className="block mb-2">
          <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.textLabel')}</div>
          <textarea className={`${inputCls} h-28 resize-y`} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
        </label>
        <div className="grid grid-cols-2 gap-2 mb-2">
          <label>
            <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.startLabel')}</div>
            <input className={inputCls} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} spellCheck={false} />
          </label>
          <label>
            <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.endLabel')}</div>
            <input className={inputCls} value={endsAt} onChange={(e) => setEndsAt(e.target.value)} placeholder="2026-07-20 00:00" spellCheck={false} />
          </label>
        </div>
        <label className="block mb-3">
          <div className="text-(--text-dim) mb-0.5">{t('timeline.story.narr.involvesLabel')}</div>
          <input className={inputCls} value={involves} onChange={(e) => setInvolves(e.target.value)} placeholder="aeri_cos, kira_photo" spellCheck={false} />
        </label>
        {err && <p className="text-(--crit) mb-2">{err}</p>}
        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={save}>{t('timeline.story.save')}</Button>
          <Button size="sm" onClick={onClose}>{t('timeline.story.cancel')}</Button>
          {ev && onDelete && (
            <Button variant="danger" size="sm" className="ml-auto" onClick={onDelete}>{t('timeline.story.narr.delete')}</Button>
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
  const { t } = useI18n();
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
      if (r.status === 503) setErr(t('timeline.story.run.errOffline'));
      else if (!r.ok || j.error) setErr(j.error ?? t('timeline.story.run.errFail', { status: r.status }));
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
          <i className="ri-clapperboard-line text-(--warn)" />
          <span className="font-semibold text-sm">{t('timeline.story.run.title')}</span>
        </div>
        <p className="text-(--text-dim) mb-2 leading-relaxed">
          {t('timeline.story.run.desc')}
        </p>
        <label className="block mb-3">
          <div className="text-(--text-dim) mb-0.5">{t('timeline.story.run.guidanceLabel')}</div>
          <textarea
            className={`${inputCls} h-20 resize-y`}
            value={guidance}
            onChange={(e) => setGuidance(e.target.value)}
            placeholder={t('timeline.story.run.guidancePh')}
            spellCheck={false}
            disabled={busy}
          />
        </label>
        {busy && (
          <p className="text-(--accent) mb-2">
            <i className="ri-loader-4-line inline-block animate-spin mr-1" />
            {t('timeline.story.run.busy')}
          </p>
        )}
        {err && <p className="text-(--crit) mb-2">{err}</p>}
        {result && (
          <div className="mb-2 border border-(--border) rounded-md p-2 bg-(--card)">
            <div className="text-(--text) font-semibold mb-1">{t('timeline.story.run.appliedTitle')}</div>
            {result.applied?.length ? (
              <ul className="list-disc pl-4 text-(--text) space-y-0.5">
                {result.applied.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            ) : (
              <p className="text-(--text-dim)">{t('timeline.story.run.noApplied')}</p>
            )}
            {result.summary && <p className="text-(--text-dim) mt-1.5 whitespace-pre-wrap">{result.summary}</p>}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={() => void run()} disabled={busy}>
            {result ? t('timeline.story.run.again') : t('timeline.story.run.start')}
          </Button>
          <Button size="sm" onClick={onClose} disabled={busy}>
            {t('timeline.story.run.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}

// 生活线/意向的只读详情弹窗已退役：剧情块点击设跨面板选中态，显示与编辑都在检视器（story-inspector.tsx）。

// ─── 自动导演（GM 导演层，docs/llm-layer/m5-gm-director.md）───

/**
 * 「自动导演」区（剧情维度左栏）：开关 + 长期导演方针（写世界文件 gm.json，模拟器现读即生效）
 * + 运行状态行（今日次数/上次自动运行/下次节律预计，经模拟器控制口；没跑显示离线，配置仍可改）。
 */
export function AutoDirectorSection() {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const TRIGGER_LABEL: Record<string, string> = {
    manual: t('timeline.story.gm.trigger.manual'),
    cadence: t('timeline.story.gm.trigger.cadence'),
    event: t('timeline.story.gm.trigger.event'),
    humanPost: t('timeline.story.gm.trigger.humanPost'),
  };
  const [enabled, setEnabled] = useState(false);
  // 披露折叠：常态只占一行（标题+开关），点标题展开方针/上限/状态；打开开关自动展开。
  const [open, setOpen] = useState(false);
  const [guidance, setGuidance] = useState('');
  const [savedGuidance, setSavedGuidance] = useState('');
  const [status, setStatus] = useState<GmStatusResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // 每天最多自动跑几次（现实日）——写世界确定性调参 gm.dailyMaxRuns，就地给个明确可改的地方。
  const [dailyCap, setDailyCap] = useState('');
  const [savingCap, setSavingCap] = useState(false);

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

  /** 读本世界 gm.dailyMaxRuns 现值（覆盖优先，否则默认）作输入初值。 */
  async function loadCap(): Promise<void> {
    try {
      const r = await fetch(`${backend}/api/tuning`);
      if (!r.ok) return;
      const d = (await r.json()) as { defaults?: { gm?: { dailyMaxRuns?: number } }; overrides?: { gm?: { dailyMaxRuns?: number } } };
      const ov = d.overrides?.gm?.dailyMaxRuns;
      const def = d.defaults?.gm?.dailyMaxRuns;
      const eff = typeof ov === 'number' ? ov : typeof def === 'number' ? def : null;
      if (eff != null) setDailyCap(String(eff));
    } catch { /* 后端不可达：空态 */ }
  }

  /** 保存上限：先拉最新 overrides，只改 gm.dailyMaxRuns 再整写，免覆盖其它调参。 */
  async function saveCap(): Promise<void> {
    const n = Number(dailyCap.trim());
    if (!Number.isFinite(n) || n < 0) return;
    setSavingCap(true);
    try {
      const r = await fetch(`${backend}/api/tuning`);
      const d = r.ok ? ((await r.json()) as { overrides?: Record<string, unknown> }) : { overrides: {} };
      const overrides = (d.overrides ?? {}) as Record<string, unknown>;
      const gm = { ...((overrides.gm as Record<string, unknown>) ?? {}), dailyMaxRuns: Math.round(n) };
      overrides.gm = gm;
      await fetch(`${backend}/api/tuning`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ overrides }),
      });
      void loadStatus();
    } catch { /* 忽略：下次再存 */ } finally {
      setSavingCap(false);
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch(`${backend}/api/gm-config`);
        if (r.ok) {
          const j = (await r.json()) as { enabled?: boolean; standingGuidance?: string };
          setEnabled(j.enabled === true);
          if (j.enabled === true) setOpen(true);
          setGuidance(j.standingGuidance ?? '');
          setSavedGuidance(j.standingGuidance ?? '');
        }
      } catch { /* 后端不可达时空态 */ }
    })();
    void loadStatus();
    void loadCap();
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
      if (!r.ok || j.error) { setErr(j.error ?? t('timeline.story.gm.errSave', { status: r.status })); return; }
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
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-xs font-semibold text-(--text) cursor-pointer"
          title={t('timeline.story.gm.expandTitle')}
        >
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
          {t('timeline.story.gm.title')}
        </button>
        <Toggle
          checked={enabled}
          onChange={(v) => {
            if (v) setOpen(true);
            void save({ enabled: v });
          }}
          disabled={busy}
          title={t('timeline.story.gm.toggleInfo')}
          className="ml-auto"
        />
      </div>
      {err && <p className="text-(--crit)">{err}</p>}
      {open && (
        <>
          <label className="block">
            <div className="mb-0.5">{t('timeline.story.gm.standingLabel')}</div>
            <textarea
              className="ui-input w-full h-16 resize-y text-[11px]"
              value={guidance}
              onChange={(e) => setGuidance(e.target.value)}
              placeholder={t('timeline.story.gm.standingPh')}
              title={t('timeline.story.gm.standingInfo')}
              spellCheck={false}
              disabled={busy}
            />
          </label>
          {dirty && (
            <Button variant="primary" size="sm" className="self-start" onClick={() => void save({})} disabled={busy}>
              {t('timeline.story.gm.saveStanding')}
            </Button>
          )}
          <label className="flex items-center gap-1.5 flex-wrap" {...infoOn(t('timeline.story.gm.dailyCapInfo'))}>
            <span className="text-(--text-dim)">{t('timeline.story.gm.dailyCapLabel')}</span>
            <input
              type="number"
              min={0}
              className="ui-input w-16 text-[11px]"
              value={dailyCap}
              onChange={(e) => setDailyCap(e.target.value)}
              onBlur={() => void saveCap()}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              disabled={savingCap}
              title={t('timeline.story.gm.dailyCapInfo')}
            />
            <span className="text-(--text-dim)">{t('timeline.story.gm.dailyCapUnit')}</span>
          </label>
          {offline ? (
            <p className="leading-relaxed">{t('timeline.story.gm.offline')}</p>
          ) : status ? (
            <div className="leading-relaxed">
              <div>{t('timeline.story.gm.todayRunsLabel')} <span className="text-(--text)">{status.todayRuns}</span>/{status.dailyMaxRuns} {t('timeline.story.gm.timesUnit')}</div>
              {status.lastAutoRun ? (
                <div title={status.lastAutoRun.summary}>
                  {t('timeline.story.gm.lastAutoLabel')}{formatSimTime(status.lastAutoRun.atSim)} ({TRIGGER_LABEL[status.lastAutoRun.trigger] ?? status.lastAutoRun.trigger})
                  <span className="block truncate text-(--text)">{status.lastAutoRun.summary}</span>
                </div>
              ) : (
                <div>{t('timeline.story.gm.neverRun')}</div>
              )}
              {status.enabled && status.nextCadenceAtSim !== null && (
                <div>{t('timeline.story.gm.nextCadenceLabel')}{formatSimTime(status.nextCadenceAtSim)}{t('timeline.story.gm.nextCadenceNote')}</div>
              )}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
