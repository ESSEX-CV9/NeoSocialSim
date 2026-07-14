import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Chip, IconButton, Segmented, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type {
  AmbientActivity,
  AmbientAnchorDef,
  AmbientEntryView,
  AmbientNameListDef,
  AmbientNameListsReadResponse,
  AmbientNameRow,
} from '@socialsim/shared';
import { formatSimTime } from './trace-meta.js';

/**
 * 人口册面板（docs/m5-ambient-population.md）：世界的氛围人口——锚点氛围号（作者声明的常驻面孔）
 * 与长尾氛围号（生成的路人）。上区管锚点声明（作者配置，直写 ambient-anchors.json，可一键同步实体化）
 * 与氛围号名单（docs/m5-ambient-name-lists.md：有限名字表 + 人设模板 + 派系，现造抽名不放回，可预铸）；
 * 下区看全部条目（皮 + 人设素描 + 露脸记账 + 发言摘录），人设素描与活跃档就地可改
 * （经模拟器控制口写名册，单写者原则；模拟器没跑时只读并提示）。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据逻辑复用。
 */

const POLL_MS = 5000;

const ACTIVITY_VALUES: Array<'' | AmbientActivity> = ['', 'day', 'night'];
const activityLabel = (t: (k: string) => string, v: string): string =>
  t(`roster.activity.${v || 'all'}`);

const LAYER_VALUES = ['all', 'anchor', 'longtail'] as const;
type Layer = (typeof LAYER_VALUES)[number];

export function RosterPanel(_props: PanelProps) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [entries, setEntries] = useState<AmbientEntryView[]>([]);
  const [anchors, setAnchors] = useState<AmbientAnchorDef[]>([]);
  const [nameLists, setNameLists] = useState<AmbientNameListsReadResponse | null>(null);
  const [layer, setLayer] = useState<Layer>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [simOnline, setSimOnline] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    async function poll(): Promise<void> {
      try {
        const [r1, r2, r3] = await Promise.all([
          fetch(`${backend}/api/ambient/roster`),
          fetch(`${backend}/api/ambient/anchors`),
          fetch(`${backend}/api/ambient/name-lists`),
        ]);
        if (!r1.ok) throw new Error(`backend ${r1.status}`);
        const roster = (await r1.json()) as { entries: AmbientEntryView[] };
        const anc = r2.ok ? ((await r2.json()) as { anchors: AmbientAnchorDef[] }) : { anchors: [] };
        const lists = r3.ok ? ((await r3.json()) as AmbientNameListsReadResponse) : null;
        // 模拟器在不在跑决定条目可不可改：探一次控制口代理（404/503 即离线）。
        const probe = await fetch(`${backend}/api/ambient/update`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: '__probe__' }),
        });
        if (alive) {
          setEntries(roster.entries);
          setAnchors(anc.anchors);
          if (lists) setNameLists(lists);
          setSimOnline(probe.status !== 503);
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
  }, [backend, reloadNonce]);

  const reload = useCallback(() => setReloadNonce((n) => n + 1), []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries
      .filter((e) => (layer === 'anchor' ? e.anchor : layer === 'longtail' ? !e.anchor : true))
      .filter((e) => !q || e.handle.toLowerCase().includes(q) || e.displayName.toLowerCase().includes(q) || (e.sketch ?? '').toLowerCase().includes(q));
  }, [entries, layer, query]);

  const anchorCount = entries.filter((e) => e.anchor).length;

  return (
    <div className="flex h-full min-h-0 flex-col text-xs text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <i className="ri-group-2-line text-(--accent)" />
        <span className="font-semibold">{t('roster.title')}</span>
        <span className="text-(--text-dim)">{t('roster.stats', { anchor: anchorCount, longtail: entries.length - anchorCount })}</span>
        <div className="ml-2">
          <Segmented
            value={layer}
            onChange={(v) => setLayer(v as Layer)}
            options={LAYER_VALUES.map((k) => ({ value: k, label: t(`roster.layer.${k}`) }))}
          />
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('roster.search.ph')}
          className="ui-input ml-auto w-48"
        />
      </div>

      {error && <p className="px-3 py-2 text-(--crit)">{error}</p>}
      {!simOnline && !error && (
        <p className="px-3 py-1.5 border-b border-(--border) text-(--text-dim)">
          <i className="ri-plug-line" /> {t('roster.simOffline')}
        </p>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        <AnchorsSection backend={backend} anchors={anchors} simOnline={simOnline} onChanged={reload} />
        <NameListsSection backend={backend} data={nameLists} simOnline={simOnline} onChanged={reload} />
        <div className="px-3 py-1.5 border-b border-(--border) text-(--text-dim) bg-(--glass-2) backdrop-blur-md">
          {t('roster.entries.count', { n: shown.length })}
        </div>
        {shown.length === 0 && (
          <p className="px-3 py-3 text-(--text-dim)">{t('roster.entries.empty')}</p>
        )}
        {shown.map((e) => (
          <EntryRow key={e.userId} entry={e} backend={backend} simOnline={simOnline} onChanged={reload} />
        ))}
      </div>
    </div>
  );
}

/** 锚点声明区：作者配置的常驻面孔——列表 + 新增/删除 + 存盘 + 同步实体化。 */
function AnchorsSection({ backend, anchors, simOnline, onChanged }: { backend: string; anchors: AmbientAnchorDef[]; simOnline: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<AmbientAnchorDef[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const rows = draft ?? anchors;
  const dirty = draft !== null;

  function edit(i: number, patch: { handle?: string; displayName?: string; sketch?: string; language?: string | undefined; activity?: AmbientActivity | undefined; follows?: string[] | undefined }): void {
    const next = rows.map((a, j) => {
      if (j !== i) return a;
      const merged: Record<string, unknown> = { ...a, ...patch };
      if (merged.language === undefined) delete merged.language; // 清空即删键（exactOptionalPropertyTypes 口径）
      if (merged.activity === undefined) delete merged.activity;
      if (merged.follows === undefined) delete merged.follows;
      return merged as unknown as AmbientAnchorDef;
    });
    setDraft(next);
  }

  async function save(): Promise<void> {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/ambient/anchors`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anchors: rows.map((a) => ({ ...a, activity: a.activity || undefined })) }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? `backend ${r.status}`);
      }
      setDraft(null);
      setMsg(t('roster.anchors.saved'));
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  async function sync(): Promise<void> {
    setSyncing(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/ambient/sync-anchors`, { method: 'POST' });
      const j = (await r.json()) as { ok?: boolean; created?: number; updated?: number; error?: string };
      if (!r.ok || !j.ok) throw new Error(r.status === 503 ? t('roster.simNotRunning') : j.error ?? `backend ${r.status}`);
      setMsg(t('roster.anchors.syncDone', { created: j.created ?? 0, updated: j.updated ?? 0 }));
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="border-b border-(--border)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-(--glass-2) backdrop-blur-md">
        <button onClick={() => setOpen((v) => !v)} className="text-(--text-dim) hover:text-(--text) cursor-pointer">
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
        </button>
        <span className="font-semibold">{t('roster.anchors.title')}</span>
        <span className="text-(--text-dim)">{t('roster.anchors.subtitle', { n: rows.length })}</span>
        <div className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--good)">{msg}</span>}
          {err && <span className="text-(--crit)">{err}</span>}
          <Button size="sm" variant="ghost" icon="ri-add-line" onClick={() => setDraft([...rows, { handle: '', displayName: '', sketch: '' }])}>
            {t('roster.anchors.add')}
          </Button>
          <Button size="sm" variant={dirty ? 'primary' : 'ghost'} onClick={() => void save()} disabled={!dirty || saving}>
            {saving ? t('roster.anchors.saving') : t('roster.anchors.save')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-(--good)"
            onClick={() => void sync()}
            disabled={!simOnline || dirty || syncing}
            title={dirty ? t('roster.anchors.syncNeedSave') : simOnline ? t('roster.anchors.syncTitle') : t('roster.simNotRunning')}
          >
            {syncing ? t('roster.anchors.syncing') : t('roster.anchors.sync')}
          </Button>
        </div>
      </div>
      {open && rows.length === 0 && (
        <p className="px-3 py-2 text-(--text-dim)">{t('roster.anchors.empty')}</p>
      )}
      {open &&
        rows.map((a, i) => (
          <div key={i} className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 border-t border-(--border)">
            <input
              value={a.displayName}
              onChange={(e) => edit(i, { displayName: e.target.value })}
              placeholder={t('roster.field.displayName')}
              className="ui-input w-28"
            />
            <span className="text-(--text-dim)">@</span>
            <input
              value={a.handle}
              onChange={(e) => edit(i, { handle: e.target.value })}
              placeholder={t('roster.field.handle')}
              className="ui-input w-28 font-mono"
            />
            <input
              value={a.sketch}
              onChange={(e) => edit(i, { sketch: e.target.value })}
              placeholder={t('roster.field.sketchPh')}
              className="ui-input flex-1"
            />
            <input
              value={a.language ?? ''}
              onChange={(e) => edit(i, { language: e.target.value || undefined })}
              placeholder={t('roster.field.language')}
              title={t('roster.field.languageTitle')}
              className="ui-input w-14"
            />
            <input
              value={(a.follows ?? []).join(', ')}
              onChange={(e) => {
                const follows = e.target.value.split(/[,，\s]+/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
                edit(i, { follows: follows.length ? follows : undefined });
              }}
              placeholder={t('roster.field.follows')}
              title={t('roster.field.followsTitle')}
              className="ui-input w-36 font-mono"
            />
            <select
              value={a.activity ?? ''}
              onChange={(e) => edit(i, { activity: (e.target.value || undefined) as AmbientActivity | undefined })}
              className="ui-input cursor-pointer"
            >
              {ACTIVITY_VALUES.map((v) => (
                <option key={v} value={v}>{activityLabel(t, v)}</option>
              ))}
            </select>
            <IconButton
              icon="ri-delete-bin-line"
              onClick={() => setDraft(rows.filter((_, j) => j !== i))}
              title={t('roster.anchors.deleteTitle')}
            />
          </div>
        ))}
    </div>
  );
}

/** 名单卡的可编辑草稿（数组与名字表用文本形态编辑，存盘时解析）。 */
interface ListDraft {
  id: string;
  label: string;
  weight: string;
  factions: string;
  language: string;
  activity: '' | AmbientActivity;
  sketchTemplate: string;
  displayNameTemplate: string;
  handleTemplates: string;
  avatarKeywords: string;
  namesText: string;
}

function toListDraft(l: AmbientNameListDef): ListDraft {
  return {
    id: l.id,
    label: l.label,
    weight: l.weight !== undefined ? String(l.weight) : '',
    factions: (l.factions ?? []).join(', '),
    language: l.language ?? '',
    activity: l.activity ?? '',
    sketchTemplate: l.sketchTemplate,
    displayNameTemplate: l.displayNameTemplate ?? '',
    handleTemplates: (l.handleTemplates ?? []).join(', '),
    avatarKeywords: (l.avatarKeywords ?? []).join(', '),
    namesText: (l.names ?? [])
      .map((n) => [n.d, n.a, ...Object.entries(n.extra ?? {}).map(([k, v]) => `${k}=${v}`)].join(','))
      .join('\n'),
  };
}

/** 名字表文本 → 行：每行 `显示名,英文拼法[,键=值…]`（中英逗号都认）。 */
function parseNamesText(text: string): AmbientNameRow[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split(/[,，]/).map((s) => s.trim());
      const extra: Record<string, string> = {};
      for (const p of parts.slice(2)) {
        const eq = p.indexOf('=');
        if (eq > 0) extra[p.slice(0, eq).trim()] = p.slice(eq + 1).trim();
      }
      return { d: parts[0] ?? '', a: parts[1] ?? '', ...(Object.keys(extra).length ? { extra } : {}) };
    });
}

function fromListDraft(d: ListDraft): AmbientNameListDef {
  const csv = (s: string) => s.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  const weight = Number(d.weight);
  return {
    id: d.id.trim(),
    label: d.label.trim(),
    sketchTemplate: d.sketchTemplate,
    ...(d.weight.trim() && Number.isFinite(weight) && weight > 0 ? { weight } : {}),
    ...(csv(d.factions).length ? { factions: csv(d.factions) } : {}),
    ...(d.language.trim() ? { language: d.language.trim() } : {}),
    ...(d.activity ? { activity: d.activity } : {}),
    ...(d.displayNameTemplate.trim() ? { displayNameTemplate: d.displayNameTemplate.trim() } : {}),
    ...(csv(d.handleTemplates).length ? { handleTemplates: csv(d.handleTemplates) } : {}),
    ...(csv(d.avatarKeywords).length ? { avatarKeywords: csv(d.avatarKeywords) } : {}),
    names: parseNamesText(d.namesText),
  };
}

/**
 * 氛围号名单区（docs/m5-ambient-name-lists.md）：一批同类角色的名字表 + 共用人设模板/派系/头像关键词。
 * 现造抽名不放回、抽干停产（可开关回落随机路人）；预铸按钮走控制口（要模拟器在跑）。
 */
function NameListsSection({
  backend,
  data,
  simOnline,
  onChanged,
}: {
  backend: string;
  data: AmbientNameListsReadResponse | null;
  simOnline: boolean;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState<{ fallback: boolean; lists: ListDraft[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [premintCounts, setPremintCounts] = useState<Record<string, string>>({});
  const [premintBusy, setPremintBusy] = useState<string | null>(null);
  const [premintMsg, setPremintMsg] = useState<Record<string, string>>({});

  const fallback = draft?.fallback ?? data?.useGrammarFallback ?? false;
  const lists = draft?.lists ?? (data?.lists ?? []).map(toListDraft);
  const dirty = draft !== null;

  function beginEdit(mutate: (cur: { fallback: boolean; lists: ListDraft[] }) => { fallback: boolean; lists: ListDraft[] }): void {
    setDraft((cur) => mutate(cur ?? { fallback, lists: lists.map((l) => ({ ...l })) }));
  }
  function editList(i: number, patch: Partial<ListDraft>): void {
    beginEdit((cur) => ({ ...cur, lists: cur.lists.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  }

  async function save(): Promise<void> {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/ambient/name-lists`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useGrammarFallback: fallback, lists: lists.map(fromListDraft) }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? `backend ${r.status}`);
      }
      setDraft(null);
      setMsg(t('roster.lists.saved'));
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  async function premint(listId: string): Promise<void> {
    const count = Math.max(1, Math.floor(Number(premintCounts[listId] ?? '10') || 10));
    setPremintBusy(listId);
    setErr(null);
    try {
      const r = await fetch(`${backend}/api/ambient/premint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listId, count }),
      });
      const j = (await r.json()) as { ok?: boolean; created?: number; remaining?: number; error?: string };
      if (!r.ok || !j.ok) throw new Error(r.status === 503 ? t('roster.simNotRunning') : j.error ?? `backend ${r.status}`);
      setPremintMsg((m) => ({ ...m, [listId]: t('roster.lists.premintDone', { created: j.created ?? 0, remaining: j.remaining ?? 0 }) }));
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setPremintBusy(null);
    }
  }

  return (
    <div className="border-b border-(--border)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-(--glass-2) backdrop-blur-md">
        <button onClick={() => setOpen((v) => !v)} className="text-(--text-dim) hover:text-(--text) cursor-pointer">
          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
        </button>
        <span className="font-semibold">{t('roster.lists.title')}</span>
        <span className="text-(--text-dim)">{t('roster.lists.subtitle', { n: lists.length })}</span>
        <label className="flex items-center gap-1.5 text-(--text-dim)" title={t('roster.lists.fallbackTitle')}>
          <Checkbox checked={fallback} onChange={(v) => beginEdit((cur) => ({ ...cur, fallback: v }))} />
          {t('roster.lists.fallback')}
        </label>
        <div className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--good)">{msg}</span>}
          {err && <span className="text-(--crit)">{err}</span>}
          <Button
            size="sm"
            variant="ghost"
            icon="ri-add-line"
            onClick={() =>
              beginEdit((cur) => ({
                ...cur,
                lists: [
                  ...cur.lists,
                  { id: '', label: '', weight: '', factions: '', language: '', activity: '', sketchTemplate: '', displayNameTemplate: '', handleTemplates: '', avatarKeywords: '', namesText: '' },
                ],
              }))
            }
          >
            {t('roster.lists.add')}
          </Button>
          <Button size="sm" variant={dirty ? 'primary' : 'ghost'} onClick={() => void save()} disabled={!dirty || saving}>
            {saving ? t('roster.lists.saving') : t('roster.lists.save')}
          </Button>
        </div>
      </div>
      {open && lists.length === 0 && <p className="px-3 py-2 text-(--text-dim)">{t('roster.lists.empty')}</p>}
      {open &&
        lists.map((l, i) => {
          const total = l.namesText.split(/\r?\n/).filter((s) => s.trim()).length;
          const used = data?.consumed[l.id] ?? 0;
          return (
            <div key={i} className="px-3 py-2 border-t border-(--border) space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <input value={l.label} onChange={(e) => editList(i, { label: e.target.value })} placeholder={t('roster.lists.field.label')} className="ui-input w-28 font-semibold" />
                <input value={l.id} onChange={(e) => editList(i, { id: e.target.value })} placeholder={t('roster.lists.field.id')} title={t('roster.lists.field.idTitle')} className="ui-input w-24 font-mono" />
                <input value={l.weight} onChange={(e) => editList(i, { weight: e.target.value })} placeholder={t('roster.lists.field.weight')} title={t('roster.lists.field.weightTitle')} className="ui-input w-14" />
                <input value={l.factions} onChange={(e) => editList(i, { factions: e.target.value })} placeholder={t('roster.lists.field.factions')} title={t('roster.lists.field.factionsTitle')} className="ui-input w-32" />
                <input value={l.language} onChange={(e) => editList(i, { language: e.target.value })} placeholder={t('roster.field.language')} title={t('roster.field.languageTitle')} className="ui-input w-14" />
                <select value={l.activity} onChange={(e) => editList(i, { activity: e.target.value as '' | AmbientActivity })} className="ui-input cursor-pointer">
                  {ACTIVITY_VALUES.map((v) => (
                    <option key={v} value={v}>{activityLabel(t, v)}</option>
                  ))}
                </select>
                <span className="text-(--text-dim) tabular-nums">{t('roster.lists.progress', { used, left: Math.max(0, total - used) })}</span>
                <IconButton
                  icon="ri-delete-bin-line"
                  onClick={() => beginEdit((cur) => ({ ...cur, lists: cur.lists.filter((_, j) => j !== i) }))}
                  title={t('roster.lists.deleteTitle')}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input value={l.sketchTemplate} onChange={(e) => editList(i, { sketchTemplate: e.target.value })} placeholder={t('roster.lists.field.sketch')} title={t('roster.lists.field.sketchTitle')} className="ui-input flex-1 min-w-48" />
                <input value={l.displayNameTemplate} onChange={(e) => editList(i, { displayNameTemplate: e.target.value })} placeholder={t('roster.lists.field.displayName')} title={t('roster.lists.field.displayNameTitle')} className="ui-input w-32" />
                <input value={l.handleTemplates} onChange={(e) => editList(i, { handleTemplates: e.target.value })} placeholder={t('roster.lists.field.handles')} title={t('roster.lists.field.handlesTitle')} className="ui-input w-36 font-mono" />
                <input value={l.avatarKeywords} onChange={(e) => editList(i, { avatarKeywords: e.target.value })} placeholder={t('roster.lists.field.avatar')} title={t('roster.lists.field.avatarTitle')} className="ui-input w-40" />
              </div>
              <textarea
                value={l.namesText}
                onChange={(e) => editList(i, { namesText: e.target.value })}
                placeholder={t('roster.lists.namesPh')}
                title={t('roster.lists.namesTitle', { n: total })}
                rows={Math.min(8, Math.max(3, total + 1))}
                className="ui-input w-full font-mono leading-relaxed"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  value={premintCounts[l.id] ?? '10'}
                  onChange={(e) => setPremintCounts((m) => ({ ...m, [l.id]: e.target.value }))}
                  className="ui-input w-14 tabular-nums"
                  title={t('roster.lists.premintCountTitle')}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  icon="ri-user-add-line"
                  onClick={() => void premint(l.id)}
                  disabled={!simOnline || dirty || premintBusy !== null || !l.id.trim()}
                  title={dirty ? t('roster.lists.premintNeedSave') : simOnline ? t('roster.lists.premintTitle') : t('roster.simNotRunning')}
                >
                  {premintBusy === l.id ? t('roster.lists.preminting') : t('roster.lists.premint')}
                </Button>
                {premintMsg[l.id] && <span className="text-(--good)">{premintMsg[l.id]}</span>}
              </div>
            </div>
          );
        })}
    </div>
  );
}

/** 人口册条目行：皮 + 记账 + 就地编辑（sketch/activity 经控制口）。 */
function EntryRow({ entry, backend, simOnline, onChanged }: { entry: AmbientEntryView; backend: string; simOnline: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const [sketch, setSketch] = useState(entry.sketch ?? '');
  const [openHistory, setOpenHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sketchDirty = sketch !== (entry.sketch ?? '');

  // 面板轮询刷新时同步外部改动（自己没在改时才跟随）。
  useEffect(() => {
    if (!sketchDirty) setSketch(entry.sketch ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry.sketch]);

  async function push(body: { sketch?: string; activity?: AmbientActivity | null }): Promise<void> {
    setSaving(true);
    setErr(null);
    try {
      const r = await fetch(`${backend}/api/ambient/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: entry.userId, ...body }),
      });
      if (!r.ok) {
        const j = (await r.json().catch(() => null)) as { error?: string } | null;
        throw new Error(r.status === 503 ? t('roster.simNotRunning') : j?.error ?? `backend ${r.status}`);
      }
      onChanged();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="px-3 py-2 border-b border-(--border)">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold">{entry.displayName}</span>
        <span className="text-(--text-dim)">@{entry.handle}</span>
        {entry.anchor && <span className="px-1 rounded text-[10px] border border-(--accent) text-(--accent)">{t('roster.badge.anchor')}</span>}
        {entry.list && <span className="px-1 rounded text-[10px] border border-(--border-2) text-(--text-dim)" title={t('roster.badge.listTitle')}>{entry.list}</span>}
        {entry.language && <Chip tone="neutral">{entry.language}</Chip>}
        <select
          value={entry.activity ?? ''}
          disabled={!simOnline || saving}
          onChange={(e) => void push({ activity: (e.target.value || null) as AmbientActivity | null })}
          title={simOnline ? t('roster.entry.activityTitle') : t('roster.simNotRunning')}
          className="ui-input text-[10px] cursor-pointer disabled:opacity-50 disabled:cursor-default"
        >
          {ACTIVITY_VALUES.map((v) => (
            <option key={v} value={v}>{activityLabel(t, v)}</option>
          ))}
        </select>
        {entry.pro.map((f) => (
          <Chip key={`p${f}`} tone="good">{t('roster.entry.pro', { f })}</Chip>
        ))}
        {entry.anti.map((f) => (
          <Chip key={`a${f}`} tone="crit">{t('roster.entry.anti', { f })}</Chip>
        ))}
        {err && <span className="text-(--crit) text-[10px]">{err}</span>}
        <span className="ml-auto text-(--text-dim) tabular-nums">
          {t('roster.entry.faceCount', { n: entry.usedCount })}
          {entry.lastUsedAtSim > 0 ? t('roster.entry.lastSeen', { time: formatSimTime(entry.lastUsedAtSim) }) : ''}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-1.5">
        <input
          value={sketch}
          disabled={!simOnline || saving}
          onChange={(e) => setSketch(e.target.value)}
          placeholder={simOnline ? t('roster.entry.sketchPh') : t('roster.entry.sketchPhOffline')}
          className="ui-input flex-1 disabled:opacity-60"
        />
        <Button size="sm" variant="primary" onClick={() => void push({ sketch })} disabled={!simOnline || !sketchDirty || saving}>
          {saving ? t('roster.entry.writing') : t('roster.entry.write')}
        </Button>
      </div>
      {entry.history.length > 0 && (
        <button onClick={() => setOpenHistory((v) => !v)} className="mt-1 text-(--text-dim) hover:text-(--accent) cursor-pointer">
          <i className={openHistory ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('roster.entry.history', { n: entry.history.length })}
        </button>
      )}
      {openHistory && (
        <div className="mt-1 space-y-0.5">
          {entry.history.map((h, i) => (
            <div key={i} className="border border-(--border) rounded-[10px] px-2 py-1 bg-(--surface) text-(--text-dim) whitespace-pre-wrap break-words">{h}</div>
          ))}
        </div>
      )}
    </div>
  );
}
