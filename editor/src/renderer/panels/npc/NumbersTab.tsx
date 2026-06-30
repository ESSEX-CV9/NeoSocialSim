import { useEffect, useMemo, useState } from 'react';
import {
  DRIVING_MODES,
  pickBand,
  type Chronotype,
  type DegradePolicy,
  type DrivingMode,
  type NpcProfile,
  type PersonaPromptConfig,
  type PostingArchetype,
} from '@socialsim/shared';
import { reloadNpcProfiles } from '../../state/npc-bus.js';
import { usePoolsView, reloadPools } from '../../state/pools-bus.js';
import { api, btn, btnPrimary, Field, input } from './ui.js';
import { PersonaBands } from './PersonaBands.js';

/**
 * 数值页：引擎用的旋钮。善恶/秩序双轴只呈现两个维度本身 + 实时显示「这数会被翻成哪句人话」，
 * 不再用「科普党」之类抽象代词。下接「心情翻译」编辑器（数值→人话分档桥）。
 */

type OverrideKey = 'postsPerActiveDay' | 'postRealizeProb' | 'reactLike' | 'reactRepost' | 'reactReply' | 'stanceTolerance';
const OVERRIDE_FIELDS: { key: OverrideKey; label: string }[] = [
  { key: 'postsPerActiveDay', label: '每活跃日发帖念头' },
  { key: 'postRealizeProb', label: '发帖兑现率 0–1' },
  { key: 'reactLike', label: '点赞倾向 0–1' },
  { key: 'reactRepost', label: '转发倾向 0–1' },
  { key: 'reactReply', label: '回复倾向 0–1' },
  { key: 'stanceTolerance', label: '立场容忍 0–1' },
];

const ARCHETYPES: { value: PostingArchetype; label: string }[] = [
  { value: 'kol', label: 'KOL（高频博主）' },
  { value: 'active', label: '活跃' },
  { value: 'regular', label: '普通（1–2 帖/天）' },
  { value: 'lurker', label: '潜水（主点赞）' },
];

interface FormState {
  drivingMode: DrivingMode;
  degradePolicy: DegradePolicy;
  lawfulness: number;
  morality: number;
  postingArchetype: PostingArchetype;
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
    postingArchetype: p.postingArchetype ?? 'regular',
    interests: (p.interests ?? []).join(', '),
    factions: (p.factions ?? []).join(', '),
    affinities: Object.entries(p.poolAffinities ?? {}).map(([key, weight]) => ({ key, weight })),
    chronotype: p.chronotype ?? 'balanced',
    customHours: Array.isArray(p.activeHours) && p.activeHours.length === 24,
    activeHours:
      Array.isArray(p.activeHours) && p.activeHours.length === 24 ? p.activeHours.map((v) => (v > 0 ? 1 : 0)) : new Array(24).fill(1),
    overrides: ov,
  };
}

export function NumbersTab({ profile }: { profile: NpcProfile }) {
  const { view } = usePoolsView();
  const [form, setForm] = useState<FormState>(() => fromProfile(profile));
  const [showAdv, setShowAdv] = useState(false);
  const [showBands, setShowBands] = useState(false);
  const [persona, setPersona] = useState<PersonaPromptConfig | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setForm(fromProfile(profile));
  }, [profile]);
  useEffect(() => {
    void reloadPools();
    void (async () => {
      try {
        setPersona((await (await api('/api/persona-prompt', 'GET')).json()) as PersonaPromptConfig);
      } catch {
        /* 忽略：拿不到翻译表只是不显示实时人话 */
      }
    })();
  }, []);

  const affinitySuggestions = useMemo(() => {
    const s = new Set<string>();
    for (const p of view?.pools ?? []) {
      s.add(p.id);
      for (const v of Object.values(p.dimensions)) s.add(v);
    }
    return [...s].sort();
  }, [view]);

  function patch(p: Partial<FormState>): void {
    setForm((f) => ({ ...f, ...p }));
  }

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const interests = form.interests.split(',').map((s) => s.trim()).filter(Boolean);
      const factions = form.factions.split(',').map((s) => s.trim()).filter(Boolean);
      const poolAffinities: Record<string, number> = {};
      for (const a of form.affinities) if (a.key.trim()) poolAffinities[a.key.trim()] = a.weight;
      const behaviorOverrides: Record<string, number> = {};
      for (const f of OVERRIDE_FIELDS) {
        const raw = form.overrides[f.key].trim();
        if (raw !== '' && Number.isFinite(Number(raw))) behaviorOverrides[f.key] = Number(raw);
      }
      const body: Record<string, unknown> = {
        drivingMode: form.drivingMode,
        degradePolicy: form.degradePolicy,
        alignment: { lawfulness: form.lawfulness, morality: form.morality },
        postingArchetype: form.postingArchetype,
        interests,
        factions,
        poolAffinities,
        chronotype: form.chronotype,
        ...(form.customHours ? { activeHours: form.activeHours } : {}),
        ...(Object.keys(behaviorOverrides).length ? { behaviorOverrides } : {}),
      };
      const res = await api(`/api/npc-profiles/${profile.userId}`, 'PUT', body);
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setMsg(`保存失败：${d.error ?? res.status}`);
        return;
      }
      setMsg('已保存（模拟器下次切世界/刷新即生效）。');
      await reloadNpcProfiles();
    } finally {
      setBusy(false);
    }
  }

  const lawText = pickBand(form.lawfulness, persona?.alignment?.lawfulness)?.behavior ?? '';
  const moralText = pickBand(form.morality, persona?.alignment?.morality)?.behavior ?? '';

  return (
    <div className="space-y-3 p-3 max-w-2xl">
      <div className="flex gap-3 flex-wrap">
        <Field label="驱动模式">
          <select className={`${input} w-40`} value={form.drivingMode} onChange={(e) => patch({ drivingMode: e.target.value as DrivingMode })}>
            {DRIVING_MODES.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="降级策略">
          <select className={`${input} w-44`} value={form.degradePolicy} onChange={(e) => patch({ degradePolicy: e.target.value as DegradePolicy })}>
            <option value="degrade">degrade（退档继续产出）</option>
            <option value="silent">silent（跳过本次、宁可不出现）</option>
          </select>
        </Field>
        <Field label="发帖档位">
          <select className={`${input} w-44`} value={form.postingArchetype} onChange={(e) => patch({ postingArchetype: e.target.value as PostingArchetype })}>
            {ARCHETYPES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field label="性格定位（拖滑杆；右侧是这数会被翻成、喂给 LLM 的人话）">
        <div className="space-y-2 max-w-xl">
          <AxisSlider label="秩序（混乱 ↔ 守序）" value={form.lawfulness} hint={lawText} onChange={(lawfulness) => patch({ lawfulness })} />
          <AxisSlider label="善恶（邪恶 ↔ 善良）" value={form.morality} hint={moralText} onChange={(morality) => patch({ morality })} />
        </div>
      </Field>

      <Field label="兴趣标签（逗号分隔；选题与「帖子是否与我相关」用）">
        <input className={`${input} w-full`} value={form.interests} onChange={(e) => patch({ interests: e.target.value })} placeholder="如 coser, 漫展, 摄影" />
      </Field>
      <Field label="圈子 / 派系（逗号分隔；选池资格 / 对家 / 站队同质性）">
        <input className={`${input} w-full`} value={form.factions} onChange={(e) => patch({ factions: e.target.value })} placeholder="如 二次元, coser" />
      </Field>

      <Field label="池亲和（键=池 id 或维度值；权重越大越常发，0=永不发）">
        <datalist id="npc-aff-opts">
          {affinitySuggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {form.affinities.map((a, i) => (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input
              className={`${input} w-44`}
              list="npc-aff-opts"
              value={a.key}
              placeholder="池 id / 维度值"
              onChange={(e) => patch({ affinities: form.affinities.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })}
            />
            <input
              type="range"
              min={0}
              max={2}
              step={0.1}
              value={a.weight}
              onChange={(e) => patch({ affinities: form.affinities.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value) } : x)) })}
            />
            <span className="text-xs w-8 text-right">{a.weight.toFixed(1)}</span>
            <button className={btn} onClick={() => patch({ affinities: form.affinities.filter((_, j) => j !== i) })}>
              <i className="ri-delete-bin-line" />
            </button>
          </div>
        ))}
        <button className={btn} onClick={() => patch({ affinities: [...form.affinities, { key: '', weight: 1 }] })}>
          <i className="ri-add-line" /> 加一条亲和
        </button>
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
            <p className="text-(--dim) text-[11px] mt-1">点亮 = 该小时在线。不自定义则按作息型曲线。</p>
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
                <input
                  className={`${input} w-full`}
                  value={form.overrides[f.key]}
                  placeholder="自动"
                  onChange={(e) => patch({ overrides: { ...form.overrides, [f.key]: e.target.value } })}
                />
              </Field>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button className={btnPrimary} disabled={busy} onClick={() => void save()}>
          <i className="ri-save-line" /> 保存数值
        </button>
        {msg && <span className="text-(--dim) text-xs">{msg}</span>}
      </div>

      <div className="border-t border-(--border) pt-2">
        <button className="text-(--dim) text-xs cursor-pointer" onClick={() => setShowBands((v) => !v)}>
          <i className={showBands ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> 心情翻译（数值 → 喂 LLM 的人话分档桥）
        </button>
        {showBands && (
          <div className="mt-2">
            <PersonaBands handle={profile.handle} />
          </div>
        )}
      </div>
    </div>
  );
}

function AxisSlider({ label, value, hint, onChange }: { label: string; value: number; hint: string; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-(--dim) text-[11px] w-32 shrink-0">{label}</span>
      <input type="range" min={-100} max={100} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-40" />
      <span className="text-xs w-10 text-right shrink-0">{value}</span>
      <span className="text-[11px] text-(--blue) truncate flex-1" title={hint}>
        {hint || '—'}
      </span>
    </div>
  );
}

function HourGrid({ hours, onToggle }: { hours: number[]; onToggle: (h: number) => void }) {
  return (
    <div className="grid grid-cols-12 gap-1" style={{ width: 'max-content' }}>
      {hours.map((v, h) => (
        <button
          key={h}
          onClick={() => onToggle(h)}
          title={`${h}:00`}
          className={`w-9 h-7 rounded border text-[10px] cursor-pointer ${v > 0 ? 'bg-(--blue) border-(--blue) text-white' : 'bg-(--chip) border-(--border) text-(--dim)'}`}
        >
          {h}
        </button>
      ))}
    </div>
  );
}
