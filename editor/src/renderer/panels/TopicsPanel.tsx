import { useCallback, useEffect, useState } from 'react';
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
 */

const STANCE_ZH: Record<InventoryStance, string> = { attack: '攻击', mock: '嘲讽', support: '支持', earnest: '认真讨论', neutral: '中立' };

interface DossierEntry { name: string; dossier: TopicDossier; fewshot: TopicFewshotRow[] }
interface ActiveRow { id: number; title: string; description?: string; heat?: number; tags?: string[]; stage?: string }

interface ListItem {
  name: string;
  lifespan: 'evergreen' | 'topical';
  hasDossier: boolean;
  active?: ActiveRow;
}

const input = 'bg-(--panel) border border-(--border) rounded px-1.5 py-0.5 text-xs';
const btn = 'px-1.5 py-0.5 rounded border cursor-pointer text-xs disabled:opacity-40 disabled:cursor-default';

export function TopicsPanel(_props: PanelProps) {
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

  if (!dossiers) return <div className="p-3 text-xs text-(--dim)">{err ?? '加载话题…'}</div>;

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
      <div className="w-52 shrink-0 border-r border-(--border) flex flex-col min-h-0 bg-(--panel2)">
        <div className="p-2 space-y-1 shrink-0">
          <button className={`${btn} w-full border-(--blue) text-(--blue)`} onClick={() => { setCreating('evergreen'); setNewName(''); }}
            {...infoOn('长期话题：这个世界一直有人聊的题材，只有档案文件夹。')}>
            <i className="ri-add-line" /> 新建长期话题
          </button>
          <button className={`${btn} w-full border-(--amber) text-(--amber)`} onClick={() => { setCreating('topical'); setNewName(''); }}
            {...infoOn('一时话题：随热点生灭，有热度和生命周期；值得写的再给它建档案。')}>
            <i className="ri-fire-line" /> 新建一时话题
          </button>
          {creating && (
            <div className="flex items-center gap-1">
              <input autoFocus className={`${input} flex-1 min-w-0`} placeholder="话题名" value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void createTopic(); if (e.key === 'Escape') setCreating(null); }} />
              <button className={`${btn} border-(--blue) text-(--blue)`} onClick={() => void createTopic()}>建</button>
            </div>
          )}
          {err && <p className="text-(--pink)">{err}</p>}
        </div>
        <div className="flex-1 overflow-y-auto min-h-0">
          {items.map((it) => (
            <button key={it.name} onClick={() => setSel(it.name)}
              className={`w-full text-left px-2.5 py-1.5 cursor-pointer border-l-2 ${sel === it.name ? 'border-(--blue) bg-[#15202b]' : 'border-transparent hover:bg-[#1a1d22]'}`}>
              <div className="flex items-center gap-1.5">
                <span className="truncate flex-1">{it.name}</span>
                {it.lifespan === 'topical'
                  ? <span className="px-1 rounded text-[10px] border border-(--amber) text-(--amber)">一时</span>
                  : <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">长期</span>}
              </div>
              <div className="flex items-center gap-1.5 text-[10px] text-(--dim)">
                {it.active && <span>热度 {(it.active.heat ?? 0).toFixed(2)}{it.active.stage ? ` · ${it.active.stage}` : ''}</span>}
                {!it.hasDossier && <span className="text-(--amber)">无档案</span>}
              </div>
            </button>
          ))}
          {!items.length && (
            <p className="px-2.5 py-3 text-(--dim)">还没有话题——建一个长期话题，写清这个圈子聊什么，批量内容才有得写。</p>
          )}
        </div>
      </div>

      {/* 右侧：编辑区 */}
      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto">
        {!selected && <p className="p-3 text-(--dim)">选一个话题编辑，或新建一个。</p>}
        {selected && (
          <div className="p-3 space-y-3">
            {selected.active && <ActiveRowCard backend={backend} row={selected.active} onChanged={() => void reload()} />}
            {selDossier ? (
              <DossierEditor key={selDossier.name} backend={backend} entry={selDossier} onSaved={() => void reload()} onDeleted={() => { setSel(null); void reload(); }} />
            ) : (
              <div className="rounded-lg border border-(--border) p-3 space-y-2">
                <p className="text-(--dim)">这个一时话题还没有档案——写手只能看到标题和简介。给它建档案，写清背景、几种看法，产出才贴事件。</p>
                <button className={`${btn} border-(--blue) text-(--blue)`}
                  onClick={() => void fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(selected.name)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ dossier: { lifespan: 'topical' }, fewshot: [] }),
                  }).then(() => reload())}>
                  <i className="ri-add-line" /> 建档案
                </button>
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
    setMsg(r.ok ? '已保存' : `保存失败：${r.status}`);
    if (r.ok) onChanged();
  }
  async function del(): Promise<void> {
    if (!confirmDel) { setConfirmDel(true); return; }
    const r = await fetch(`${backend}/api/topics/active/${row.id}`, { method: 'DELETE' });
    if (r.ok || r.status === 204) onChanged();
    else setMsg(`删除失败：${r.status}`);
  }

  return (
    <div className="rounded-lg border border-(--amber) p-3 space-y-2">
      <div className="flex items-center gap-2">
        <i className="ri-fire-line text-(--amber)" />
        <span className="font-semibold">一时话题</span>
        {row.stage && <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)" {...infoOn('生命周期由引擎自己推进（冒头→发酵→退潮），这里只读。')}>{row.stage}</span>}
        <span className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--dim)">{msg}</span>}
          <button className={`${btn} border-(--blue) text-(--blue)`} disabled={!dirty} onClick={() => void save()}>保存</button>
          <button className={`${btn} ${confirmDel ? 'border-(--pink) text-(--pink)' : 'border-(--border) text-(--dim)'}`} onClick={() => void del()}>
            {confirmDel ? '再点一次确认删除' : '删除'}
          </button>
        </span>
      </div>
      <label className="block" {...infoOn('没建档案时写手只能看到这段简介，尽量写具体。')}>
        <span className="text-(--dim)">简介</span>
        <textarea className={`${input} w-full h-14 mt-0.5`} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </label>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1.5" {...infoOn('热度 0~1：越热的话题回复配给越多、越容易被聊起。')}>
          <span className="text-(--dim)">热度</span>
          <input type="number" min={0} max={1} step={0.05} className={`${input} w-20`} value={heat} onChange={(e) => setHeat(Number(e.target.value))} />
        </label>
        <div className="flex-1" {...infoOn('受众词（tags）：带这些标签的账号才聊这个话题；建了档案后以档案的受众词为准。')}>
          <ChipsInput label="受众词" value={tags} onChange={setTags} placeholder="回车添加" />
        </div>
      </div>
    </div>
  );
}

/** 话题档案编辑器：背景 / 常聊角度 / 典型看法 / 说话习惯 / 例帖库 / 受众词 / 指定名单 / 其他设置。 */
function DossierEditor({ backend, entry, onSaved, onDeleted }: { backend: string; entry: DossierEntry; onSaved: () => void; onDeleted: () => void }) {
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
      setMsg('已存盘（模拟器下轮补水即读到）');
      onSaved();
    } catch (e) {
      setMsg(`保存失败：${String(e instanceof Error ? e.message : e)}`);
    } finally {
      setBusy(false);
    }
  }
  async function del(): Promise<void> {
    if (!confirmDel) { setConfirmDel(true); return; }
    const r = await fetch(`${backend}/api/topics/dossiers/${encodeURIComponent(entry.name)}`, { method: 'DELETE' });
    if (r.ok) onDeleted();
    else setMsg(`删除失败：${r.status}`);
  }

  const set = (patch: Partial<TopicDossier>): void => setDz((d) => ({ ...d, ...patch }));
  const sec = 'rounded-lg border border-(--border) p-3 space-y-2';
  const secTitle = 'flex items-center gap-2 font-semibold';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-sm font-bold">{entry.name}</span>
        <span className="px-1 rounded text-[10px] border border-(--border) text-(--dim)">{dz.lifespan === 'evergreen' ? '长期' : '一时'}</span>
        <span className="ml-auto flex items-center gap-1.5">
          {msg && <span className="text-(--dim)">{msg}</span>}
          <button className={`${btn} border-(--blue) text-(--blue)`} disabled={!dirty || busy} onClick={() => void save()}>
            {busy ? '存盘中…' : '保存档案'}
          </button>
          <button className={`${btn} ${confirmDel ? 'border-(--pink) text-(--pink)' : 'border-(--border) text-(--dim)'}`} onClick={() => void del()}>
            {confirmDel ? '再点一次确认删除' : '删除档案'}
          </button>
        </span>
      </div>

      <div className={sec} {...infoOn('写手拿背景当世界知识——这个圈子是怎么回事、现在什么状况、大家默认知道什么。写得越具体产出越贴。')}>
        <div className={secTitle}><i className="ri-book-open-line text-(--blue)" /> 背景介绍</div>
        <textarea className={`${input} w-full h-28`} value={dz.background ?? ''} onChange={(e) => set({ background: e.target.value })}
          placeholder="这个话题是怎么回事、圈子什么状况、圈内人默认知道哪些事、最近的气氛。写满写具体，长度不限。" />
      </div>

      <div className={sec} {...infoOn('这个话题下反复出现的讨论角度，决定一批产出里各类帖子的分布。')}>
        <div className={secTitle}><i className="ri-compass-3-line text-(--blue)" /> 大家常聊的角度
          <button className={`${btn} ml-auto border-(--border) text-(--dim)`} onClick={() => set({ angles: [...(dz.angles ?? []), { name: '', desc: '', weight: 1 }] })}><i className="ri-add-line" /> 加一个角度</button>
        </div>
        {(dz.angles ?? []).map((a, i) => (
          <AngleRow key={i} value={a}
            onChange={(next) => set({ angles: (dz.angles ?? []).map((x, j) => (j === i ? next : x)) })}
            onDelete={() => set({ angles: (dz.angles ?? []).filter((_, j) => j !== i) })} />
        ))}
        {!(dz.angles ?? []).length && <p className="text-(--dim)">还没写角度——比如「晒图」「求推荐」「行情」，每个角度写清大家一般怎么聊。</p>}
      </div>

      <div className={sec} {...infoOn('同一话题下不同人的看法与聊法。每种看法写满一块；被指定该看法的账号发帖只用它允许的态度。大多数话题的看法之间和平共处。')}>
        <div className={secTitle}><i className="ri-team-line text-(--blue)" /> 几种典型看法
          <button className={`${btn} ml-auto border-(--border) text-(--dim)`} onClick={() => set({ viewpoints: [...(dz.viewpoints ?? []), { name: '', desc: '', weight: 1, stances: ['earnest', 'neutral'] }] })}><i className="ri-add-line" /> 加一种看法</button>
        </div>
        {(dz.viewpoints ?? []).map((v, i) => (
          <ViewpointRow key={i} value={v}
            onChange={(next) => set({ viewpoints: (dz.viewpoints ?? []).map((x, j) => (j === i ? next : x)) })}
            onDelete={() => set({ viewpoints: (dz.viewpoints ?? []).filter((_, j) => j !== i) })} />
        ))}
        {!(dz.viewpoints ?? []).length && <p className="text-(--dim)">还没写看法——没写时批次的态度比例用全局默认配比。</p>}
      </div>

      <div className={sec} {...infoOn('这个圈子特有的黑话、梗、常用句式、称呼习惯——决定产出像不像圈内人说的话。')}>
        <div className={secTitle}><i className="ri-chat-voice-line text-(--blue)" /> 圈子说话的习惯</div>
        <textarea className={`${input} w-full h-20`} value={dz.voice ?? ''} onChange={(e) => set({ voice: e.target.value })}
          placeholder="黑话、梗、常用句式、称呼习惯。给写手的写作材料，和下面的匹配关键词分工不同。" />
      </div>

      <div className={sec} {...infoOn('这个话题下典型帖子的实例，按角度或看法分组。例子是决定产出语言地道程度的最有效材料。')}>
        <div className={secTitle}><i className="ri-double-quotes-l text-(--blue)" /> 话题例帖库
          <button className={`${btn} ml-auto border-(--border) text-(--dim)`} onClick={() => setRows([...rows, { group: '', examples: [''] }])}><i className="ri-add-line" /> 加一组</button>
        </div>
        {rows.map((r, i) => (
          <FewshotGroup key={i} value={r}
            onChange={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))}
            onDelete={() => setRows(rows.filter((_, j) => j !== i))} />
        ))}
        {!rows.length && <p className="text-(--dim)">还没有例帖——写几条这个圈子里典型帖子的实例，写手写出来才像圈内人。</p>}
      </div>

      <div className={sec}>
        <div className={secTitle}><i className="ri-group-line text-(--blue)" /> 谁会聊，以及指定谁怎么聊</div>
        <div {...infoOn('与账号的圈子/兴趣标签同一套词；账号标签与受众词有交集才有资格聊这个话题。不写=谁都不能聊。')}>
          <ChipsInput label="受众词" value={dz.audience ?? []} onChange={(v) => set({ audience: v })} placeholder="如 coser、数码，回车添加" />
        </div>
        <PinsList dossier={dz} onChange={(pins) => set({ pins })} />
      </div>

      <div className={sec}>
        <div className={secTitle}><i className="ri-settings-4-line text-(--blue)" /> 其他设置</div>
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex-1 min-w-52" {...infoOn('帖子文本里出现这些词，引擎就认为这帖在聊本话题（给引擎做匹配用，与说话习惯分工不同）。')}>
            <ChipsInput label="匹配关键词" value={dz.keywords ?? []} onChange={(v) => set({ keywords: v })} placeholder="回车添加" />
          </div>
          <label className="flex items-center gap-1.5" {...infoOn('语言码（zh/en/ja/ko…），留空=世界默认语言。')}>
            <span className="text-(--dim)">语言</span>
            <input className={`${input} w-16`} value={dz.language ?? ''} onChange={(e) => set({ language: e.target.value || undefined } as Partial<TopicDossier>)} placeholder="默认" />
          </label>
          <label className="flex items-center gap-1.5" {...infoOn('这个话题的预写内容囤多少条，留空用全局水位。')}>
            <span className="text-(--dim)">囤货水位</span>
            <input type="number" min={0} className={`${input} w-16`} value={dz.watermark?.standalone ?? ''}
              onChange={(e) => set({ watermark: e.target.value === '' ? undefined : { standalone: Number(e.target.value) } } as Partial<TopicDossier>)} placeholder="全局" />
          </label>
        </div>
      </div>
    </div>
  );
}

function AngleRow({ value, onChange, onDelete }: { value: TopicAngle; onChange: (v: TopicAngle) => void; onDelete: () => void }) {
  return (
    <div className="rounded border border-[#15171b] p-2 space-y-1">
      <div className="flex items-center gap-1.5">
        <input className={`${input} w-32`} placeholder="角度名（如 晒图）" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        <label className="flex items-center gap-1 text-(--dim)" {...infoOn('相对比重：这个角度的帖子在一批产出里占多大分量。')}>
          比重 <input type="number" min={1} className={`${input} w-14`} value={value.weight ?? 1} onChange={(e) => onChange({ ...value, weight: Number(e.target.value) || 1 })} />
        </label>
        <button className="ml-auto px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer" onClick={onDelete}><i className="ri-delete-bin-line" /></button>
      </div>
      <textarea className={`${input} w-full h-12`} placeholder="这个角度下大家一般怎么聊（一段说明）" value={value.desc} onChange={(e) => onChange({ ...value, desc: e.target.value })} />
    </div>
  );
}

function ViewpointRow({ value, onChange, onDelete }: { value: TopicViewpoint; onChange: (v: TopicViewpoint) => void; onDelete: () => void }) {
  const toggle = (s: InventoryStance): void => {
    const has = value.stances.includes(s);
    onChange({ ...value, stances: has ? value.stances.filter((x) => x !== s) : [...value.stances, s] });
  };
  return (
    <div className="rounded border border-[#15171b] p-2 space-y-1">
      <div className="flex items-center gap-1.5">
        <input className={`${input} w-32`} placeholder="看法名（如 参数党）" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        <label className="flex items-center gap-1 text-(--dim)" {...infoOn('相对占比：这个话题下多少人是这种看法，决定批次里各看法的内容比例。')}>
          占比 <input type="number" min={1} className={`${input} w-14`} value={value.weight ?? 1} onChange={(e) => onChange({ ...value, weight: Number(e.target.value) || 1 })} />
        </label>
        <button className="ml-auto px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer" onClick={onDelete}><i className="ri-delete-bin-line" /></button>
      </div>
      <textarea className={`${input} w-full h-16`} value={value.desc} onChange={(e) => onChange({ ...value, desc: e.target.value })}
        placeholder="这么想的人怎么想、发帖什么口吻、爱说什么、绝不说什么、对别的看法什么态度。写满一块。" />
      <div className="flex items-center gap-2 flex-wrap" {...infoOn('这种看法的人发帖允许用的态度——写手越出这个范围的产出会被引擎丢弃。')}>
        <span className="text-(--dim)">允许态度</span>
        {INVENTORY_STANCES.map((s) => (
          <label key={s} className="flex items-center gap-1 cursor-pointer">
            <input type="checkbox" className="accent-(--blue)" checked={value.stances.includes(s)} onChange={() => toggle(s)} />
            {STANCE_ZH[s]}
          </label>
        ))}
      </div>
    </div>
  );
}

/** 指定名单：点名账号 → 看法或不聊。被指定的不走圈子推断、点名即资格、排名单优先。 */
function PinsList({ dossier, onChange }: { dossier: TopicDossier; onChange: (pins: TopicPin[]) => void }) {
  const { profiles } = useNpcProfiles();
  const pins = dossier.pins ?? [];
  const vps = (dossier.viewpoints ?? []).map((v) => v.name).filter(Boolean);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2" {...infoOn('点名具体账号，规定它聊这个话题时持哪种看法、或完全不聊。规定过的账号不走自动推断，标签对不上受众词也算有资格。')}>
        <span className="text-(--dim)">指定名单</span>
        <button className={`${btn} border-(--border) text-(--dim)`}
          onClick={() => onChange([...pins, { handle: '', viewpoint: vps[0] ?? null }])}>
          <i className="ri-add-line" /> 点名一个账号
        </button>
        {!vps.length && <span className="text-[10px] text-(--dim)">（先在上面写至少一种看法，或点名后选「不聊」）</span>}
      </div>
      {pins.map((p, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <span className="text-(--dim)">@</span>
          <input className={`${input} w-36 font-mono`} list="topic-pin-handles" placeholder="handle" value={p.handle}
            onChange={(e) => onChange(pins.map((x, j) => (j === i ? { ...x, handle: e.target.value } : x)))} />
          <select className={`${input} cursor-pointer`} value={p.viewpoint ?? '__silent__'}
            onChange={(e) => onChange(pins.map((x, j) => (j === i ? { ...x, viewpoint: e.target.value === '__silent__' ? null : e.target.value } : x)))}>
            {vps.map((v) => <option key={v} value={v}>{v}</option>)}
            <option value="__silent__">不聊这个话题</option>
          </select>
          <button className="px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer" onClick={() => onChange(pins.filter((_, j) => j !== i))}>
            <i className="ri-delete-bin-line" />
          </button>
        </div>
      ))}
      <datalist id="topic-pin-handles">
        {(profiles ?? []).map((p) => <option key={p.handle} value={p.handle} />)}
      </datalist>
    </div>
  );
}

function FewshotGroup({ value, onChange, onDelete }: { value: TopicFewshotRow; onChange: (v: TopicFewshotRow) => void; onDelete: () => void }) {
  return (
    <div className="rounded border border-[#15171b] p-2 space-y-1">
      <div className="flex items-center gap-1.5">
        <input className={`${input} w-40`} placeholder="分组名（角度或看法名）" value={value.group} onChange={(e) => onChange({ ...value, group: e.target.value })} />
        <span className="text-[10px] text-(--dim)">{value.examples.length} 条</span>
        <button className={`${btn} ml-auto border-(--border) text-(--dim)`} onClick={() => onChange({ ...value, examples: [...value.examples, ''] })}><i className="ri-add-line" /> 加一条</button>
        <button className="px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer" onClick={onDelete}><i className="ri-delete-bin-line" /></button>
      </div>
      {value.examples.map((ex, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <textarea className={`${input} flex-1 h-10`} placeholder="一条典型帖子的实例" value={ex}
            onChange={(e) => onChange({ ...value, examples: value.examples.map((x, j) => (j === i ? e.target.value : x)) })} />
          <button className="px-1 rounded text-(--dim) hover:text-(--pink) cursor-pointer" onClick={() => onChange({ ...value, examples: value.examples.filter((_, j) => j !== i) })}>
            <i className="ri-close-line" />
          </button>
        </div>
      ))}
    </div>
  );
}

/** 标签输入：回车添加、点 × 删除。 */
function ChipsInput({ label, value, onChange, placeholder }: { label: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState('');
  function add(): void {
    const v = draft.trim();
    if (!v || value.includes(v)) { setDraft(''); return; }
    onChange([...value, v]);
    setDraft('');
  }
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <span className="text-(--dim) shrink-0">{label}</span>
      {value.map((v) => (
        <span key={v} className="flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-(--border) bg-(--chip)">
          {v}
          <button className="text-(--dim) hover:text-(--pink) cursor-pointer" onClick={() => onChange(value.filter((x) => x !== v))}><i className="ri-close-line" /></button>
        </span>
      ))}
      <input className={`${input} w-32`} value={draft} placeholder={placeholder ?? '回车添加'}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
        onBlur={add} />
    </div>
  );
}
