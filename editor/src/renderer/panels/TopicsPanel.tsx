import { useCallback, useEffect, useState } from 'react';
import { Button, IconButton, Chip, Checkbox, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type { InventoryStance, TopicAngle, TopicDossier, TopicFewshotRow, TopicPin, TopicViewpoint } from '@socialsim/shared';
import { INVENTORY_STANCES } from '@socialsim/shared';
import { infoOn } from '../state/info-store.js';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';

/**
 * 话题面板（docs/m5-topic-dossier.md §五）：左列话题列表（长期 + 一时统一列出），右侧话题档案编辑。
 * 档案 = 批量写手对这个圈子的全部认知：背景介绍、常聊角度、典型看法、说话习惯、话题例帖、
 * 受众词与指定名单。存盘写 topics/<话题名>/ 两文件，模拟器补水现读、即时生效。
 * 一时话题的运行行（标题/热度/生命周期）经编辑器后端代理社交站管理接口。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据逻辑复用。
 */

interface DossierEntry { name: string; dossier: TopicDossier; fewshot: TopicFewshotRow[] }
interface ActiveRow { id: number; title: string; description?: string; heat?: number; tags?: string[]; stage?: string }

interface ListItem {
  name: string;
  lifespan: 'evergreen' | 'topical';
  hasDossier: boolean;
  active?: ActiveRow;
}

const sec = 'rounded-[10px] border border-(--border) bg-(--surface) p-3 space-y-2';
const secTitle = 'flex items-center gap-2 font-semibold';
const rowCard = 'rounded-[10px] border border-(--border) bg-(--card) p-2 space-y-1';

export function TopicsPanel(_props: PanelProps) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [dossiers, setDossiers] = useState<DossierEntry[] | null>(null);
  const [actives, setActives] = useState<ActiveRow[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [creating, setCreating] = useState<'evergreen' | 'topical' | null>(null);
  const [newName, setNewName] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [r1, r2] = await Promise.all([fetch(`${backend}/api/topics/dossiers`), fetch(`${backend}/api/topics/active`)]);
      if (!r1.ok) throw new Error(`backend ${r1.status}`);
      const d = (await r1.json()) as { topics?: DossierEntry[] };
      const a = r2.ok ? ((await r2.json()) as { topics?: ActiveRow[] }) : { topics: [] };
      setDossiers(d.topics ?? []);
      setActives(a.topics ?? []);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    void reload();
    void reloadNpcProfiles(); // 指定名单的账号提示用
  }, [reload]);

  if (!dossiers) return <div className="p-3 text-xs text-(--text-dim)">{err ?? t('topics.loading')}</div>;

  // 合并列表：档案（长期 + 一时的档案）∪ 一时运行行（按名字并）。
  const byName = new Map<string, ListItem>();
  for (const d of dossiers) byName.set(d.name, { name: d.name, lifespan: d.dossier.lifespan, hasDossier: true });
  for (const a of actives) {
    const cur = byName.get(a.title);
    if (cur) byName.set(a.title, { ...cur, lifespan: 'topical', active: a });
    else byName.set(a.title, { name: a.title, lifespan: 'topical', hasDossier: false, active: a });
  }
  const items = [...byName.values()].sort((x, y) => (x.lifespan === y.lifespan ? x.name.localeCompare(y.name) : x.lifespan === 'evergreen' ? -1 : 1));
  const selected = sel ? byName.get(sel) : undefined;
  const selDossier = sel ? dossiers.find((d) => d.name === sel) : undefined;

  async function createTopic(): Promise<void> {
    const name = newName.trim();
    if (!name || !creating) return;
    setErr(null);
    try {
      if (creating === 'topical') {
        const r = await fetch(`${backend}/api/topics/active`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: name }),
        });
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `backend ${r.status}`);
      } else {
        const r = await fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(name)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dossier: { lifespan: 'evergreen' }, fewshot: [] }),
        });
        if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `backend ${r.status}`);
      }
      setCreating(null);
      setNewName('');
      await reload();
      setSel(name);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  return (
    <div className="flex h-full min-h-0 text-xs text-(--text)">
      {/* 左列：话题列表 */}
      <div className="w-52 shrink-0 border-r border-(--border) flex flex-col min-h-0 bg-(--glass-2) backdrop-blur-md">
        <div className="p-2 space-y-1 shrink-0">
          <Button size="sm" icon="ri-add-line" className="w-full" onClick={() => { setCreating('evergreen'); setNewName(''); }}
            {...infoOn(t('topics.newEvergreen.info'))}>
            {t('topics.newEvergreen')}
          </Button>
          <Button size="sm" icon="ri-fire-line" className="w-full" onClick={() => { setCreating('topical'); setNewName(''); }}
            {...infoOn(t('topics.newTopical.info'))}>
            {t('topics.newTopical')}
          </Button>
          {creating && (
            <div className="flex items-center gap-1">
              <input autoFocus className="ui-input flex-1 min-w-0" placeholder={t('topics.name.ph')} value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void createTopic(); if (e.key === 'Escape') setCreating(null); }} />
              <Button variant="primary" size="sm" onClick={() => void createTopic()}>{t('topics.create')}</Button>
            </div>
          )}
          {err && <p className="text-(--crit)">{err}</p>}
        </div>
        <div className="flex-1 overflow-y-auto min-h-0">
          {items.map((it) => {
            const activeSel = sel === it.name;
            return (
              <button key={it.name} onClick={() => setSel(it.name)}
                className={`w-full text-left px-2.5 py-1.5 cursor-pointer border-l-2 transition-colors ${activeSel ? 'border-(--accent) text-(--accent)' : 'border-transparent hover:bg-(--surface)'}`}
                style={activeSel ? { backgroundColor: 'color-mix(in oklab, var(--accent) 14%, transparent)' } : undefined}>
                <div className="flex items-center gap-1.5">
                  <span className="truncate flex-1">{it.name}</span>
                  {it.lifespan === 'topical'
                    ? <Chip tone="warn">{t('topics.badge.topical')}</Chip>
                    : <Chip>{t('topics.badge.evergreen')}</Chip>}
                </div>
                <div className="flex items-center gap-1.5 text-[10px] text-(--text-dim)">
                  {it.active && <span>{t('topics.heat', { n: (it.active.heat ?? 0).toFixed(2) })}{it.active.stage ? ` · ${it.active.stage}` : ''}</span>}
                  {!it.hasDossier && <span className="text-(--warn)">{t('topics.noDossier')}</span>}
                </div>
              </button>
            );
          })}
          {!items.length && (
            <p className="px-2.5 py-3 text-(--text-dim)">{t('topics.emptyList')}</p>
          )}
        </div>
      </div>

      {/* 右侧：编辑区 */}
      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto">
        {!selected && <p className="p-3 text-(--text-dim)">{t('topics.pickOrNew')}</p>}
        {selected && (
          <div className="p-3 space-y-3">
            {selected.active && <ActiveRowCard backend={backend} row={selected.active} onChanged={() => void reload()} />}
            {selDossier ? (
              <DossierEditor key={selDossier.name} backend={backend} entry={selDossier} onSaved={() => void reload()} onDeleted={() => { setSel(null); void reload(); }} />
            ) : (
              <div className={sec}>
                <p className="text-(--text-dim)">{t('topics.topicalNoDossier')}</p>
                <Button size="sm" icon="ri-add-line"
                  onClick={() => void fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(selected.name)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ dossier: { lifespan: 'topical' }, fewshot: [] }),
                  }).then(async (r) => {
                    if (!r.ok) { setErr(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `backend ${r.status}`); return; }
                    setErr(null);
                    await reload();
                  })}>
                  {t('topics.createDossier')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** 一时话题运行行：标题/简介/热度/受众词（tags）经管理接口；生命周期只读。 */
function ActiveRowCard({ backend, row, onChanged }: { backend: string; row: ActiveRow; onChanged: () => void }) {
  const { t } = useI18n();
  const [desc, setDesc] = useState(row.description ?? '');
  const [heat, setHeat] = useState(row.heat ?? 0);
  const [tags, setTags] = useState<string[]>(row.tags ?? []);
  const [confirmDel, setConfirmDel] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = desc !== (row.description ?? '') || heat !== (row.heat ?? 0) || tags.join(',') !== (row.tags ?? []).join(',');

  async function save(): Promise<void> {
    setMsg(null);
    const r = await fetch(`${backend}/api/topics/active/${row.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: desc, heat, tags }),
    });
    setMsg(r.ok ? t('topics.saved') : t('topics.saveFailStatus', { status: r.status }));
    if (r.ok) onChanged();
  }
  async function del(): Promise<void> {
    if (!confirmDel) { setConfirmDel(true); return; }
    const r = await fetch(`${backend}/api/topics/active/${row.id}`, { method: 'DELETE' });
    if (r.ok || r.status === 204) onChanged();
    else setMsg(t('topics.deleteFailStatus', { status: r.status }));
  }

  return (
    <div className="rounded-[10px] border border-(--warn) bg-(--surface) p-3 space-y-2">
      <div className="flex items-center gap-2">
        <i className="ri-fire-line text-(--warn)" />
        <span className="font-semibold">{t('topics.active.title')}</span>
        {row.stage && <span {...infoOn(t('topics.active.stage.info'))}><Chip>{row.stage}</Chip></span>}
        <span className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--text-dim)">{msg}</span>}
          <Button variant="primary" size="sm" disabled={!dirty} onClick={() => void save()}>{t('topics.save')}</Button>
          <Button variant={confirmDel ? 'danger' : 'ghost'} size="sm" onClick={() => void del()}>
            {confirmDel ? t('topics.confirmDelete') : t('topics.delete')}
          </Button>
        </span>
      </div>
      <label className="block" {...infoOn(t('topics.desc.info'))}>
        <span className="text-(--text-dim)">{t('topics.desc')}</span>
        <textarea className="ui-input w-full h-14 mt-0.5" value={desc} onChange={(e) => setDesc(e.target.value)} />
      </label>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1.5" {...infoOn(t('topics.heat.info'))}>
          <span className="text-(--text-dim)">{t('topics.heatLabel')}</span>
          <input type="number" min={0} max={1} step={0.05} className="ui-input w-20" value={heat} onChange={(e) => setHeat(Number(e.target.value))} />
        </label>
        <div className="flex-1" {...infoOn(t('topics.tags.info'))}>
          <ChipsInput label={t('topics.audience')} value={tags} onChange={setTags} placeholder={t('topics.enterToAdd')} />
        </div>
      </div>
    </div>
  );
}

/** 话题档案编辑器：背景 / 常聊角度 / 典型看法 / 说话习惯 / 例帖库 / 受众词 / 指定名单 / 其他设置。 */
function DossierEditor({ backend, entry, onSaved, onDeleted }: { backend: string; entry: DossierEntry; onSaved: () => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const deep = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const [dz, setDz] = useState<TopicDossier>(() => deep(entry.dossier));
  const [rows, setRows] = useState<TopicFewshotRow[]>(() => deep(entry.fewshot));
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify({ dz, rows }) !== JSON.stringify({ dz: entry.dossier, rows: entry.fewshot });

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(entry.name)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dossier: dz, fewshot: rows }),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `backend ${r.status}`);
      // 用服务端返回的规范化结果回填本地态（后端会剔空行/trim），否则 dirty 永不清。
      const saved = (await r.json()) as DossierEntry;
      setDz(deep(saved.dossier));
      setRows(deep(saved.fewshot));
      setMsg(t('topics.dossier.saved'));
      onSaved();
    } catch (e) {
      setMsg(t('topics.saveFail', { e: String(e instanceof Error ? e.message : e) }));
    } finally {
      setBusy(false);
    }
  }
  async function del(): Promise<void> {
    if (!confirmDel) { setConfirmDel(true); return; }
    const r = await fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(entry.name)}`, { method: 'DELETE' });
    if (r.ok) onDeleted();
    else setMsg(t('topics.deleteFailStatus', { status: r.status }));
  }

  const set = (patch: Partial<TopicDossier>): void => setDz((d) => ({ ...d, ...patch }));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-bold">{entry.name}</span>
        <Chip>{dz.lifespan === 'evergreen' ? t('topics.badge.evergreen') : t('topics.badge.topical')}</Chip>
        <span className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--text-dim)">{msg}</span>}
          <Button variant="primary" size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? t('topics.savingDossier') : t('topics.saveDossier')}
          </Button>
          <Button variant={confirmDel ? 'danger' : 'ghost'} size="sm" onClick={() => void del()}>
            {confirmDel ? t('topics.confirmDelete') : t('topics.deleteDossier')}
          </Button>
        </span>
      </div>

      <div className={sec} {...infoOn(t('topics.background.info'))}>
        <div className={secTitle}><i className="ri-book-open-line text-(--accent)" /> {t('topics.background')}</div>
        <textarea className="ui-input w-full h-28" value={dz.background ?? ''} onChange={(e) => set({ background: e.target.value })}
          placeholder={t('topics.background.ph')} />
      </div>

      <div className={sec} {...infoOn(t('topics.angles.info'))}>
        <div className={secTitle}><i className="ri-compass-3-line text-(--accent)" /> {t('topics.angles')}
          <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => set({ angles: [...(dz.angles ?? []), { name: '', desc: '', weight: 1 }] })}>{t('topics.addAngle')}</Button>
        </div>
        {(dz.angles ?? []).map((a, i) => (
          <AngleRow key={i} value={a}
            onChange={(next) => set({ angles: (dz.angles ?? []).map((x, j) => (j === i ? next : x)) })}
            onDelete={() => set({ angles: (dz.angles ?? []).filter((_, j) => j !== i) })} />
        ))}
        {!(dz.angles ?? []).length && <p className="text-(--text-dim)">{t('topics.angles.empty')}</p>}
      </div>

      <div className={sec} {...infoOn(t('topics.viewpoints.info'))}>
        <div className={secTitle}><i className="ri-team-line text-(--accent)" /> {t('topics.viewpoints')}
          <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => set({ viewpoints: [...(dz.viewpoints ?? []), { name: '', desc: '', weight: 1, stances: ['earnest', 'neutral'] }] })}>{t('topics.addViewpoint')}</Button>
        </div>
        {(dz.viewpoints ?? []).map((v, i) => (
          <ViewpointRow key={i} value={v}
            onChange={(next) => set({ viewpoints: (dz.viewpoints ?? []).map((x, j) => (j === i ? next : x)) })}
            onDelete={() => set({ viewpoints: (dz.viewpoints ?? []).filter((_, j) => j !== i) })} />
        ))}
        {!(dz.viewpoints ?? []).length && <p className="text-(--text-dim)">{t('topics.viewpoints.empty')}</p>}
      </div>

      <div className={sec} {...infoOn(t('topics.voice.info'))}>
        <div className={secTitle}><i className="ri-chat-voice-line text-(--accent)" /> {t('topics.voice')}</div>
        <textarea className="ui-input w-full h-20" value={dz.voice ?? ''} onChange={(e) => set({ voice: e.target.value })}
          placeholder={t('topics.voice.ph')} />
      </div>

      <div className={sec} {...infoOn(t('topics.examples.info'))}>
        <div className={secTitle}><i className="ri-double-quotes-l text-(--accent)" /> {t('topics.examples')}
          <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => setRows([...rows, { group: '', examples: [''] }])}>{t('topics.addGroup')}</Button>
        </div>
        {rows.map((r, i) => (
          <FewshotGroup key={i} value={r}
            onChange={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))}
            onDelete={() => setRows(rows.filter((_, j) => j !== i))} />
        ))}
        {!rows.length && <p className="text-(--text-dim)">{t('topics.examples.empty')}</p>}
      </div>

      <div className={sec}>
        <div className={secTitle}><i className="ri-group-line text-(--accent)" /> {t('topics.audienceSection')}</div>
        <div {...infoOn(t('topics.audience.info'))}>
          <ChipsInput label={t('topics.audience')} value={dz.audience ?? []} onChange={(v) => set({ audience: v })} placeholder={t('topics.audience.ph')} />
        </div>
        <PinsList dossier={dz} onChange={(pins) => set({ pins })} />
      </div>

      <div className={sec}>
        <div className={secTitle}><i className="ri-settings-4-line text-(--accent)" /> {t('topics.otherSettings')}</div>
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex-1 min-w-52" {...infoOn(t('topics.keywords.info'))}>
            <ChipsInput label={t('topics.keywords')} value={dz.keywords ?? []} onChange={(v) => set({ keywords: v })} placeholder={t('topics.enterToAdd')} />
          </div>
          <label className="flex items-center gap-1.5" {...infoOn(t('topics.language.info'))}>
            <span className="text-(--text-dim)">{t('topics.language')}</span>
            <input className="ui-input w-16" value={dz.language ?? ''} onChange={(e) => set({ language: e.target.value || undefined } as Partial<TopicDossier>)} placeholder={t('topics.language.ph')} />
          </label>
          <label className="flex items-center gap-1.5" {...infoOn(t('topics.watermark.info'))}>
            <span className="text-(--text-dim)">{t('topics.watermark')}</span>
            <input type="number" min={0} className="ui-input w-16" value={dz.watermark?.standalone ?? ''}
              onChange={(e) => set({ watermark: e.target.value === '' ? undefined : { standalone: Number(e.target.value) } } as Partial<TopicDossier>)} placeholder={t('topics.watermark.ph')} />
          </label>
        </div>
      </div>
    </div>
  );
}

function AngleRow({ value, onChange, onDelete }: { value: TopicAngle; onChange: (v: TopicAngle) => void; onDelete: () => void }) {
  const { t } = useI18n();
  return (
    <div className={rowCard}>
      <div className="flex items-center gap-1.5">
        <input className="ui-input w-32" placeholder={t('topics.angle.name.ph')} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        <label className="flex items-center gap-1 text-(--text-dim)" {...infoOn(t('topics.angle.weight.info'))}>
          {t('topics.weight')} <input type="number" min={1} className="ui-input w-14" value={value.weight ?? 1} onChange={(e) => onChange({ ...value, weight: Number(e.target.value) || 1 })} />
        </label>
        <IconButton icon="ri-delete-bin-line" className="ml-auto" onClick={onDelete} title={t('topics.delete')} />
      </div>
      <textarea className="ui-input w-full h-12" placeholder={t('topics.angle.desc.ph')} value={value.desc} onChange={(e) => onChange({ ...value, desc: e.target.value })} />
    </div>
  );
}

function ViewpointRow({ value, onChange, onDelete }: { value: TopicViewpoint; onChange: (v: TopicViewpoint) => void; onDelete: () => void }) {
  const { t } = useI18n();
  const toggle = (s: InventoryStance): void => {
    const has = value.stances.includes(s);
    onChange({ ...value, stances: has ? value.stances.filter((x) => x !== s) : [...value.stances, s] });
  };
  return (
    <div className={rowCard}>
      <div className="flex items-center gap-1.5">
        <input className="ui-input w-32" placeholder={t('topics.viewpoint.name.ph')} value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        <label className="flex items-center gap-1 text-(--text-dim)" {...infoOn(t('topics.viewpoint.share.info'))}>
          {t('topics.share')} <input type="number" min={1} className="ui-input w-14" value={value.weight ?? 1} onChange={(e) => onChange({ ...value, weight: Number(e.target.value) || 1 })} />
        </label>
        <IconButton icon="ri-delete-bin-line" className="ml-auto" onClick={onDelete} title={t('topics.delete')} />
      </div>
      <textarea className="ui-input w-full h-16" value={value.desc} onChange={(e) => onChange({ ...value, desc: e.target.value })}
        placeholder={t('topics.viewpoint.desc.ph')} />
      <div className="flex items-center gap-2 flex-wrap" {...infoOn(t('topics.viewpoint.stances.info'))}>
        <span className="text-(--text-dim)">{t('topics.allowedStances')}</span>
        {INVENTORY_STANCES.map((s) => (
          <Checkbox key={s} checked={value.stances.includes(s)} onChange={() => toggle(s)}>
            {t(`topics.stance.${s}`)}
          </Checkbox>
        ))}
      </div>
    </div>
  );
}

/** 指定名单：点名账号 → 看法或不聊。被指定的不走圈子推断、点名即资格、排名单优先。 */
function PinsList({ dossier, onChange }: { dossier: TopicDossier; onChange: (pins: TopicPin[]) => void }) {
  const { t } = useI18n();
  const { profiles } = useNpcProfiles();
  const pins = dossier.pins ?? [];
  const vps = (dossier.viewpoints ?? []).map((v) => v.name).filter(Boolean);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2" {...infoOn(t('topics.pins.info'))}>
        <span className="text-(--text-dim)">{t('topics.pinList')}</span>
        <Button size="sm" icon="ri-add-line" onClick={() => onChange([...pins, { handle: '', viewpoint: vps[0] ?? null }])}>
          {t('topics.addPin')}
        </Button>
        {!vps.length && <span className="text-[10px] text-(--text-dim)">{t('topics.pins.needViewpoint')}</span>}
      </div>
      {pins.map((p, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <span className="text-(--text-dim)">@</span>
          <input className="ui-input w-36 font-mono" list="topic-pin-handles" placeholder={t('topics.handle.ph')} value={p.handle}
            onChange={(e) => onChange(pins.map((x, j) => (j === i ? { ...x, handle: e.target.value } : x)))} />
          <select className="ui-input cursor-pointer" value={p.viewpoint ?? '__silent__'}
            onChange={(e) => onChange(pins.map((x, j) => (j === i ? { ...x, viewpoint: e.target.value === '__silent__' ? null : e.target.value } : x)))}>
            {vps.map((v) => <option key={v} value={v}>{v}</option>)}
            <option value="__silent__">{t('topics.silent')}</option>
          </select>
          <IconButton icon="ri-delete-bin-line" onClick={() => onChange(pins.filter((_, j) => j !== i))} title={t('topics.delete')} />
        </div>
      ))}
      <datalist id="topic-pin-handles">
        {(profiles ?? []).map((p) => <option key={p.handle} value={p.handle} />)}
      </datalist>
    </div>
  );
}

function FewshotGroup({ value, onChange, onDelete }: { value: TopicFewshotRow; onChange: (v: TopicFewshotRow) => void; onDelete: () => void }) {
  const { t } = useI18n();
  return (
    <div className={rowCard}>
      <div className="flex items-center gap-1.5">
        <input className="ui-input w-40" placeholder={t('topics.group.name.ph')} value={value.group} onChange={(e) => onChange({ ...value, group: e.target.value })} />
        <span className="text-[10px] text-(--text-dim)">{t('topics.exampleCount', { n: value.examples.length })}</span>
        <Button size="sm" icon="ri-add-line" className="ml-auto" onClick={() => onChange({ ...value, examples: [...value.examples, ''] })}>{t('topics.addExample')}</Button>
        <IconButton icon="ri-delete-bin-line" onClick={onDelete} title={t('topics.delete')} />
      </div>
      {value.examples.map((ex, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <textarea className="ui-input flex-1 h-10" placeholder={t('topics.example.ph')} value={ex}
            onChange={(e) => onChange({ ...value, examples: value.examples.map((x, j) => (j === i ? e.target.value : x)) })} />
          <IconButton icon="ri-close-line" onClick={() => onChange({ ...value, examples: value.examples.filter((_, j) => j !== i) })} title={t('topics.remove')} />
        </div>
      ))}
    </div>
  );
}

/** 标签输入：回车添加、点 × 删除。 */
function ChipsInput({ label, value, onChange, placeholder }: { label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  function add(): void {
    const v = draft.trim();
    if (!v || value.includes(v)) { setDraft(''); return; }
    onChange([...value, v]);
    setDraft('');
  }
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span className="text-(--text-dim) shrink-0">{label}</span>
      {value.map((v) => (
        <Chip key={v} className="gap-0.5">
          {v}
          <button className="text-(--text-faint) hover:text-(--crit) cursor-pointer" onClick={() => onChange(value.filter((x) => x !== v))}><i className="ri-close-line" /></button>
        </Chip>
      ))}
      <input className="ui-input w-32" value={draft} placeholder={placeholder ?? t('topics.enterToAdd')}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
        onBlur={add} />
    </div>
  );
}
