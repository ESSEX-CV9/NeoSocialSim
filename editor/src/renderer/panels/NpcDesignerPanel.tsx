import { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { DRIVING_MODES, type Chronotype, type DegradePolicy, type DrivingMode, type NpcProfile } from '@socialsim/shared';
import { useNpcProfiles, reloadNpcProfiles } from '../state/npc-bus.js';
import { usePoolsView, reloadPools } from '../state/pools-bus.js';

/**
 * NPC 设计器面板（1.7，按 docs/m5-npc-model.md 建模）：建号 + 编辑被设计角色的档案。
 * 作者只填少量旋钮——性格定位（九宫格双轴）/ 兴趣 / 圈子 / 池亲和 / 作息型 / 可选行为精调——
 * 其余性格细项与行为参数由模拟器按 TuningService 的派生公式自动算出，不在此手填死值。
 *
 * 范围：氛围背景账号不在此创建（世界级氛围人口规格 + 生成器，后续里程碑）；驱动模式只开放
 * 确定性能跑的（纯模拟器），半/纯 LLM 待 LLM 行为层；立场（stances）由圈子派生、暂不在此手编。
 * 跨面板共享态走 npc-bus（pub/sub 单例），不复制快照。
 */

const SELECTABLE_MODES = DRIVING_MODES.filter((m) => m.deterministic);

const input = 'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
const btn = 'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer';
const btnPrimary = 'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer';

function api(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<Response> {
  const url = `${window.editor.backendUrl}${path}`;
  if (method === 'GET') return fetch(url);
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export function NpcDesignerPanel(_props: IDockviewPanelProps) {
  const { profiles, error } = useNpcProfiles();
  useEffect(() => { void reloadNpcProfiles(); void reloadPools(); }, []);

  if (error && !profiles) return <div className="p-3.5"><p className="text-(--pink) text-sm">编辑器后端不可达：{error}</p></div>;
  if (!profiles) return <div className="p-3.5"><p className="text-(--dim) text-sm">加载中…</p></div>;
  return <NpcBrowser profiles={profiles} />;
}

const NEW = ' new';

function NpcBrowser({ profiles }: { profiles: NpcProfile[] }) {
  const [sel, setSel] = useState<string | null>(null);
  const sorted = [...profiles].sort((a, b) => a.userId - b.userId);

  return (
    <div className="flex h-full">
      <div className="w-56 shrink-0 border-r border-(--border) flex flex-col min-h-0">
        <div className="p-2 shrink-0">
          <button className={`${btnPrimary} w-full`} onClick={() => setSel(NEW)}><i className="ri-user-add-line" /> 新建账号</button>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-1 min-h-0">
          {sorted.map((p) => (
            <button
              key={p.userId}
              className={`w-full text-left px-2 py-1.5 rounded-lg border text-xs cursor-pointer ${sel === String(p.userId) ? 'bg-(--chip) border-(--blue)' : 'bg-transparent border-(--border) hover:bg-(--chip)'}`}
              onClick={() => setSel(String(p.userId))}
            >
              <div className="flex items-center gap-1.5">
                <span className="truncate">@{p.handle}</span>
                <span className="ml-auto text-[10px] text-(--dim)">{modeLabel(p.drivingMode)}</span>
              </div>
              <div className="text-(--dim) text-[11px] truncate">{(p.interests ?? []).join(' · ') || '—'}</div>
            </button>
          ))}
          {!sorted.length && <p className="text-(--dim) text-xs px-1 py-2">暂无被驱动账号，点「新建账号」。</p>}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto min-w-0">
        {sel === null && <p className="text-(--dim) text-xs p-3">选一个账号编辑，或点「新建账号」。</p>}
        {sel !== null && <NpcEditor key={sel} profiles={profiles} sel={sel} onSelect={setSel} />}
      </div>
    </div>
  );
}

function modeLabel(mode: DrivingMode): string {
  return DRIVING_MODES.find((m) => m.key === mode)?.label ?? mode;
}

type OverrideKey = 'postsPerActiveDay' | 'postRealizeProb' | 'reactLike' | 'reactRepost' | 'reactReply' | 'stanceTolerance';
const OVERRIDE_FIELDS: { key: OverrideKey; label: string }[] = [
  { key: 'postsPerActiveDay', label: '每活跃日发帖念头' },
  { key: 'postRealizeProb', label: '发帖兑现率 0–1' },
  { key: 'reactLike', label: '点赞倾向 0–1' },
  { key: 'reactRepost', label: '转发倾向 0–1' },
  { key: 'reactReply', label: '回复倾向 0–1' },
  { key: 'stanceTolerance', label: '立场容忍 0–1' },
];

interface FormState {
  drivingMode: DrivingMode;
  degradePolicy: DegradePolicy;
  lawfulness: number;
  morality: number;
  interests: string;
  factions: string;
  affinities: { key: string; weight: number }[];
  chronotype: Chronotype;
  customHours: boolean;
  activeHours: number[];
  overrides: Record<OverrideKey, string>;
}

function emptyOverrides(): Record<OverrideKey, string> {
  return { postsPerActiveDay: '', postRealizeProb: '', reactLike: '', reactRepost: '', reactReply: '', stanceTolerance: '' };
}

function emptyForm(): FormState {
  return {
    drivingMode: 'pure_sim', degradePolicy: 'degrade',
    lawfulness: 0, morality: 0,
    interests: '', factions: '', affinities: [],
    chronotype: 'balanced', customHours: false, activeHours: new Array(24).fill(1),
    overrides: emptyOverrides(),
  };
}

function fromProfile(p: NpcProfile): FormState {
  const ov = emptyOverrides();
  for (const f of OVERRIDE_FIELDS) {
    const v = p.behaviorOverrides?.[f.key];
    if (typeof v === 'number') ov[f.key] = String(v);
  }
  return {
    drivingMode: p.drivingMode,
    degradePolicy: p.degradePolicy ?? 'degrade',
    lawfulness: p.alignment?.lawfulness ?? 0,
    morality: p.alignment?.morality ?? 0,
    interests: (p.interests ?? []).join(', '),
    factions: (p.factions ?? []).join(', '),
    affinities: Object.entries(p.poolAffinities ?? {}).map(([key, weight]) => ({ key, weight })),
    chronotype: p.chronotype ?? 'balanced',
    customHours: Array.isArray(p.activeHours) && p.activeHours.length === 24,
    activeHours: Array.isArray(p.activeHours) && p.activeHours.length === 24 ? p.activeHours.map((v) => (v > 0 ? 1 : 0)) : new Array(24).fill(1),
    overrides: ov,
  };
}

function NpcEditor({ profiles, sel, onSelect }: { profiles: NpcProfile[]; sel: string; onSelect: (k: string) => void }) {
  const existing = sel === NEW ? null : profiles.find((p) => String(p.userId) === sel) ?? null;
  const { view } = usePoolsView();

  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [form, setForm] = useState<FormState>(emptyForm());
  const [showAdv, setShowAdv] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMsg(null); setShowAdv(false);
    if (existing) { setHandle(existing.handle); setDisplayName(''); setForm(fromProfile(existing)); }
    else { setHandle(''); setDisplayName(''); setForm(emptyForm()); }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const affinitySuggestions = useMemo(() => {
    const s = new Set<string>();
    for (const p of view?.pools ?? []) { s.add(p.id); for (const v of Object.values(p.dimensions)) s.add(v); }
    return [...s].sort();
  }, [view]);

  function patch(p: Partial<FormState>) { setForm((f) => ({ ...f, ...p })); }

  function buildProfileBody(): Record<string, unknown> {
    const interests = form.interests.split(',').map((s) => s.trim()).filter(Boolean);
    const factions = form.factions.split(',').map((s) => s.trim()).filter(Boolean);
    const poolAffinities: Record<string, number> = {};
    for (const a of form.affinities) if (a.key.trim()) poolAffinities[a.key.trim()] = a.weight;
    const behaviorOverrides: Record<string, number> = {};
    for (const f of OVERRIDE_FIELDS) {
      const raw = form.overrides[f.key].trim();
      if (raw !== '' && Number.isFinite(Number(raw))) behaviorOverrides[f.key] = Number(raw);
    }
    return {
      drivingMode: form.drivingMode,
      degradePolicy: form.degradePolicy,
      alignment: { lawfulness: form.lawfulness, morality: form.morality },
      interests,
      factions,
      poolAffinities,
      chronotype: form.chronotype,
      ...(form.customHours ? { activeHours: form.activeHours } : {}),
      ...(Object.keys(behaviorOverrides).length ? { behaviorOverrides } : {}),
    };
  }

  async function save() {
    setBusy(true); setMsg(null);
    try {
      let userId: number;
      if (existing) {
        userId = existing.userId;
      } else {
        if (!handle.trim() || !displayName.trim()) { setMsg('新建账号需填 handle 与昵称。'); return; }
        const res = await api('/api/npc-accounts', 'POST', { handle: handle.trim(), displayName: displayName.trim() });
        const data = (await res.json().catch(() => ({}))) as { id?: number; error?: string };
        if (!res.ok || typeof data.id !== 'number') { setMsg(`建号失败：${data.error ?? res.status}`); return; }
        userId = data.id;
      }
      const res = await api(`/api/npc-profiles/${userId}`, 'PUT', buildProfileBody());
      if (!res.ok) { const d = (await res.json().catch(() => ({}))) as { error?: string }; setMsg(`保存档案失败：${d.error ?? res.status}`); return; }
      setMsg('已保存（模拟器下次切世界/刷新即驱动该账号）。');
      await reloadNpcProfiles();
      onSelect(String(userId));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setBusy(true);
    try {
      const res = await api(`/api/npc-profiles/${existing.userId}`, 'DELETE');
      if (res.ok || res.status === 204) { await reloadNpcProfiles(); onSelect(NEW); }
      else setMsg(`删除失败：${res.status}`);
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-3 p-3 max-w-2xl">
      {existing ? (
        <Field label="账号"><div className="text-sm">@{existing.handle} <span className="text-(--dim) text-xs">(id {existing.userId})</span></div></Field>
      ) : (
        <div className="flex gap-3 flex-wrap">
          <Field label="handle（拟真，勿用 sim_/bot/npc/序号等）"><input className={`${input} w-52`} value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="如 linchen_ph" /></Field>
          <Field label="昵称（displayName）"><input className={`${input} w-52`} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="如 林辰" /></Field>
        </div>
      )}

      <div className="flex gap-3 flex-wrap">
        <Field label="驱动模式">
          <select className={`${input} w-40`} value={form.drivingMode} onChange={(e) => patch({ drivingMode: e.target.value as DrivingMode })}>
            {SELECTABLE_MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </Field>
        <Field label="降级策略">
          <select className={`${input} w-44`} value={form.degradePolicy} onChange={(e) => patch({ degradePolicy: e.target.value as DegradePolicy })}>
            <option value="degrade">degrade（退档继续产出）</option>
            <option value="silent">silent（跳过本次、宁可不出现）</option>
          </select>
        </Field>
      </div>
      <p className="text-(--dim) text-[11px]">半 LLM / 纯 LLM 模式的内容由 LLM 生成，待 LLM 行为层接入后开放选择。</p>

      <Field label="性格定位（点九宫格选位，或拖滑杆精调；其余性格与行为参数由它自动派生）">
        <NineGrid lawfulness={form.lawfulness} morality={form.morality} onPick={(lawfulness, morality) => patch({ lawfulness, morality })} />
        <div className="space-y-1.5 mt-2 max-w-md">
          <AxisSlider label="秩序（混乱 ↔ 守序）" value={form.lawfulness} onChange={(lawfulness) => patch({ lawfulness })} />
          <AxisSlider label="善恶（邪恶 ↔ 善良）" value={form.morality} onChange={(morality) => patch({ morality })} />
        </div>
      </Field>

      <Field label="兴趣标签（逗号分隔；选题与「帖子是否与我相关」用）"><input className={`${input} w-full`} value={form.interests} onChange={(e) => patch({ interests: e.target.value })} placeholder="如 原神, 摄影" /></Field>
      <Field label="圈子 / 派系（逗号分隔；选池资格 / 对家 / 站队同质性）"><input className={`${input} w-full`} value={form.factions} onChange={(e) => patch({ factions: e.target.value })} placeholder="如 二游玩家, 原神" /></Field>

      <Field label="池亲和（键=池 id 或维度值；权重越大越常发，0=永不发）">
        <datalist id="npc-aff-opts">{affinitySuggestions.map((s) => <option key={s} value={s} />)}</datalist>
        {form.affinities.map((a, i) => (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input className={`${input} w-44`} list="npc-aff-opts" value={a.key} placeholder="池 id / 维度值" onChange={(e) => patch({ affinities: form.affinities.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
            <input type="range" min={0} max={2} step={0.1} value={a.weight} onChange={(e) => patch({ affinities: form.affinities.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)) })} />
            <span className="text-xs w-8 text-right">{a.weight.toFixed(1)}</span>
            <button className={btn} onClick={() => patch({ affinities: form.affinities.filter((_, j) => j !== i) })}><i className="ri-delete-bin-line" /></button>
          </div>
        ))}
        <button className={btn} onClick={() => patch({ affinities: [...form.affinities, { key: '', weight: 1 }] })}><i className="ri-add-line" /> 加一条亲和</button>
      </Field>

      <Field label="作息">
        <div className="flex items-center gap-3 flex-wrap">
          <select className={`${input} w-32`} value={form.chronotype} onChange={(e) => patch({ chronotype: e.target.value as Chronotype })}>
            <option value="early">早睡早起</option>
            <option value="balanced">全天（晚高峰）</option>
            <option value="night">夜猫子</option>
          </select>
          <label className="flex items-center gap-1.5 text-xs cursor-pointer">
            <input type="checkbox" checked={form.customHours} onChange={(e) => patch({ customHours: e.target.checked })} />
            自定义活跃小时（覆盖作息型）
          </label>
        </div>
        {form.customHours && (
          <div className="mt-2">
            <HourGrid hours={form.activeHours} onToggle={(h) => patch({ activeHours: form.activeHours.map((v, i) => (i === h ? (v > 0 ? 0 : 1) : v)) })} />
            <p className="text-(--dim) text-[11px] mt-1">点亮 = 该小时在线。不自定义则按作息型曲线（带强弱）。</p>
          </div>
        )}
      </Field>

      <div>
        <button className="text-(--dim) text-xs cursor-pointer" onClick={() => setShowAdv((v) => !v)}>
          <i className={showAdv ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 行为精调（留空 = 按性格自动派生）
        </button>
        {showAdv && (
          <div className="grid grid-cols-2 gap-2 mt-2">
            {OVERRIDE_FIELDS.map((f) => (
              <Field key={f.key} label={f.label}>
                <input className={`${input} w-full`} value={form.overrides[f.key]} placeholder="自动"
                  onChange={(e) => patch({ overrides: { ...form.overrides, [f.key]: e.target.value } })} />
              </Field>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}><i className="ri-save-line" /> 保存</button>
        {existing && <button className={`${btn} text-(--pink)`} disabled={busy} onClick={() => void remove()}><i className="ri-delete-bin-line" /> 删档案</button>}
      </div>
      {msg && <p className="text-(--dim) text-xs">{msg}</p>}
    </div>
  );
}

// 九宫格：行 = 善良→中立→邪恶，列 = 守序→中立→混乱。点格设 alignment 到该格中心。
const NINE: { lawful: number; moral: number; label: string }[][] = [
  [{ lawful: 67, moral: 67, label: '正能量/科普' }, { lawful: 0, moral: 67, label: '夸夸/知心' }, { lawful: -67, moral: 67, label: '仗义喷子' }],
  [{ lawful: 67, moral: 0, label: '考据党' }, { lawful: 0, moral: 0, label: '普通路人' }, { lawful: -67, moral: 0, label: '乐子人/玩梗' }],
  [{ lawful: 67, moral: -67, label: '阴阳键政' }, { lawful: 0, moral: -67, label: '流量贩子' }, { lawful: -67, moral: -67, label: '纯杠精' }],
];
function third(v: number): number { return v >= 34 ? 1 : v <= -34 ? -1 : 0; }

function NineGrid({ lawfulness, morality, onPick }: { lawfulness: number; morality: number; onPick: (l: number, m: number) => void }) {
  return (
    <div className="inline-grid grid-cols-3 gap-1" style={{ width: 'max-content' }}>
      {NINE.flat().map((c, i) => {
        const active = third(lawfulness) === third(c.lawful) && third(morality) === third(c.moral);
        return (
          <button key={i} onClick={() => onPick(c.lawful, c.moral)}
            className={`w-24 h-12 rounded-lg border text-[11px] leading-tight px-1 cursor-pointer ${active ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border) text-(--text) hover:bg-[#2a2e33]'}`}>
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

function AxisSlider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-(--dim) text-[11px] w-32 shrink-0">{label}</span>
      <input type="range" min={-100} max={100} value={value} onChange={(e) => onChange(Number(e.target.value))} className="flex-1" />
      <span className="text-xs w-10 text-right">{value}</span>
    </div>
  );
}

function HourGrid({ hours, onToggle }: { hours: number[]; onToggle: (h: number) => void }) {
  return (
    <div className="grid grid-cols-12 gap-1" style={{ width: 'max-content' }}>
      {hours.map((v, h) => (
        <button key={h} onClick={() => onToggle(h)} title={`${h}:00`}
          className={`w-9 h-7 rounded border text-[10px] cursor-pointer ${v > 0 ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border) text-(--dim)'}`}>
          {h}
        </button>
      ))}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><label className="block text-(--dim) text-[11px] mb-1">{label}</label>{children}</div>;
}
