import { useEffect, useMemo, useState } from 'react';
import {
  DRIVING_MODES,
  TRAIT_NAMES,
  pickBand,
  type Chronotype,
  type DegradePolicy,
  type DrivingMode,
  type NpcParamsResponse,
  type NpcProfile,
  type PersonaPromptConfig,
  type PersonaTraits,
  type PostingArchetype,
} from '@socialsim/shared';
import { reloadNpcProfiles } from '../../state/npc-bus.js';
import { usePoolsView, reloadPools } from '../../state/pools-bus.js';
import { infoOn } from '../../state/info-store.js';
import { traitRange } from '../bridge/expr-utils.js';
import { api } from './ui.js';
import { btn, btnPrimary, Checkbox, Field, input } from '../../ui.js';

/**
 * 数值页：引擎用的旋钮。善恶/秩序双轴只呈现两个维度本身 + 实时显示「这数会被翻成哪句人话」，
 * 不再用「科普党」之类抽象代词。分档材料的编辑在「下行桥编辑」面板（BridgePanel）。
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
  follows: string;
  /** 初始关系：她开局就认识谁、什么温度（好感 -100..100、熟悉度 0..1）。 */
  initialRelations: { handle: string; affinity: number; salience: number }[];
  affinities: { key: string; weight: number }[];
  chronotype: Chronotype;
  customHours: boolean;
  activeHours: number[];
  overrides: Record<OverrideKey, string>;
  /** 性格细项覆盖（trait key → 输入串；空 = 按双轴派生）。 */
  traitOverrides: Record<string, string>;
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
  const tov: Record<string, string> = {};
  for (const { key } of TRAIT_NAMES) {
    const v = p.personaOverrides?.[key as keyof PersonaTraits];
    tov[key] = typeof v === 'number' ? String(v) : '';
  }
  return {
    drivingMode: p.drivingMode,
    degradePolicy: p.degradePolicy ?? 'degrade',
    lawfulness: p.alignment?.lawfulness ?? 0,
    morality: p.alignment?.morality ?? 0,
    postingArchetype: p.postingArchetype ?? 'regular',
    interests: (p.interests ?? []).join(', '),
    factions: (p.factions ?? []).join(', '),
    follows: (p.follows ?? []).join(', '),
    initialRelations: (p.initialRelations ?? []).map((r) => ({ handle: r.handle, affinity: r.affinity, salience: r.salience })),
    affinities: Object.entries(p.poolAffinities ?? {}).map(([key, weight]) => ({ key, weight })),
    chronotype: p.chronotype ?? 'balanced',
    customHours: Array.isArray(p.activeHours) && p.activeHours.length === 24,
    activeHours:
      Array.isArray(p.activeHours) && p.activeHours.length === 24 ? p.activeHours.map((v) => (v > 0 ? 1 : 0)) : new Array(24).fill(1),
    overrides: ov,
    traitOverrides: tov,
  };
}

export function NumbersTab({ profile }: { profile: NpcProfile }) {
  const { view } = usePoolsView();
  const [form, setForm] = useState<FormState>(() => fromProfile(profile));
  const [showAdv, setShowAdv] = useState(false);
  const [persona, setPersona] = useState<PersonaPromptConfig | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runtime, setRuntime] = useState<NpcParamsResponse | null>(null);
  const [runtimeErr, setRuntimeErr] = useState<string | null>(null);

  useEffect(() => {
    setForm(fromProfile(profile));
  }, [profile]);

  /** 参数现值来自模拟器控制口（单写者原则）；模拟器没跑则只读离线。 */
  async function loadRuntime(): Promise<void> {
    try {
      const res = await api('/api/npc-params', 'POST', { handle: profile.handle });
      const data = (await res.json().catch(() => ({}))) as NpcParamsResponse & { error?: string };
      if (res.ok && !data.error) {
        setRuntime(data);
        setRuntimeErr(null);
      } else {
        setRuntime(null);
        setRuntimeErr(data.error ?? `后端 ${res.status}`);
      }
    } catch {
      setRuntime(null);
      setRuntimeErr('模拟器未运行');
    }
  }
  useEffect(() => {
    void loadRuntime();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.handle]);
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
      const follows = form.follows.split(/[,，\s]+/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
      const initialRelations = form.initialRelations
        .map((r) => ({ handle: r.handle.trim().replace(/^@/, ''), affinity: Math.round(r.affinity), salience: r.salience }))
        .filter((r) => r.handle);
      const poolAffinities: Record<string, number> = {};
      for (const a of form.affinities) if (a.key.trim()) poolAffinities[a.key.trim()] = a.weight;
      const behaviorOverrides: Record<string, number> = {};
      for (const f of OVERRIDE_FIELDS) {
        const raw = form.overrides[f.key].trim();
        if (raw !== '' && Number.isFinite(Number(raw))) behaviorOverrides[f.key] = Number(raw);
      }
      const personaOverrides: Record<string, number> = {};
      for (const { key } of TRAIT_NAMES) {
        const raw = (form.traitOverrides[key] ?? '').trim();
        if (raw !== '' && Number.isFinite(Number(raw))) personaOverrides[key] = Number(raw);
      }
      const body: Record<string, unknown> = {
        drivingMode: form.drivingMode,
        degradePolicy: form.degradePolicy,
        alignment: { lawfulness: form.lawfulness, morality: form.morality },
        postingArchetype: form.postingArchetype,
        interests,
        factions,
        ...(follows.length ? { follows } : {}),
        ...(initialRelations.length ? { initialRelations } : {}),
        // 档案是整替语义：language 面板没有编辑位，不透传会被保存洗掉（follows 同理已随表单带上）。
        ...(profile.language ? { language: profile.language } : {}),
        poolAffinities,
        chronotype: form.chronotype,
        ...(form.customHours ? { activeHours: form.activeHours } : {}),
        ...(Object.keys(behaviorOverrides).length ? { behaviorOverrides } : {}),
        ...(Object.keys(personaOverrides).length ? { personaOverrides } : {}),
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
        <div {...infoOn('这个账号有多依赖大模型：纯模拟 = 状态机 + 预写内容，零调用；半 LLM = 引擎决定何时说什么、大模型现场写词；纯 LLM = 发不发、写什么全由大模型自主。')}>
          <Field label="驱动模式">
            <select className={`${input} w-40`} value={form.drivingMode} onChange={(e) => patch({ drivingMode: e.target.value as DrivingMode })}>
              {DRIVING_MODES.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div {...infoOn('大模型忙不过来或没配模型时怎么办：降档继续 = 退到更便宜的产出方式照常发；宁缺勿滥 = 这次干脆不发。重要账号建议宁缺勿滥，免得掉出人设。')}>
          <Field label="降级策略">
            <select className={`${input} w-44`} value={form.degradePolicy} onChange={(e) => patch({ degradePolicy: e.target.value as DegradePolicy })}>
              <option value="degrade">降档继续（资源不足时退到更低档照常产出）</option>
              <option value="silent">宁缺勿滥（资源不足时跳过本次动作）</option>
            </select>
          </Field>
        </div>
        <div {...infoOn('这个号发帖有多勤：决定每天的基础发帖念头数，也决定合成粉丝的起步盘子（KOL 粉多、潜水粉少）。')}>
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
      </div>

      <Field label="性格定位（右侧实时显示该数值对应的行为描述）">
        <div className="space-y-2 max-w-xl">
          <AxisSlider label="秩序（混乱 ↔ 守序）" value={form.lawfulness} hint={lawText} onChange={(lawfulness) => patch({ lawfulness })} />
          <AxisSlider label="善恶（邪恶 ↔ 善良）" value={form.morality} hint={moralText} onChange={(morality) => patch({ morality })} />
        </div>
      </Field>

      <Field label="性格细项（留空 = 按双轴派生；填值即覆盖该项）">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 max-w-xl">
          {TRAIT_NAMES.map(({ key, zh }) => {
            const [lo, hi] = traitRange(key);
            const rt = runtime?.traits.find((t) => t.key === key);
            const derived = rt ? String(Math.round(rt.base * 100) / 100) : '';
            return (
              <div key={key} className="flex items-center gap-2">
                <span className="text-(--dim) text-[11px] w-20 shrink-0">{zh}</span>
                <input
                  className={`${input} w-20`}
                  value={form.traitOverrides[key] ?? ''}
                  placeholder={derived || '派生'}
                  onChange={(e) => patch({ traitOverrides: { ...form.traitOverrides, [key]: e.target.value } })}
                />
                <span className="text-(--dim) text-[10px] shrink-0">
                  {lo}–{hi}
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-(--dim) text-[11px] mt-1">输入框的灰字是当前双轴派生出的基线值（模拟器在跑时可见）。</p>
      </Field>

      <div {...infoOn('它平时关注什么：与话题受众词有交集才会聊那个话题、刷到相关帖才觉得"与我有关"。词汇要和话题档案的受众词是同一套。')}>
        <Field label="兴趣标签（逗号分隔；选题与「帖子是否与我相关」用）">
          <input className={`${input} w-full`} value={form.interests} onChange={(e) => patch({ interests: e.target.value })} placeholder="如 coser, 漫展, 摄影" />
        </Field>
      </div>
      <div {...infoOn('它属于哪些圈子：决定对自家话题只友好聊、对对家话题只来踩（对家关系在派系对立表里配）。比兴趣更强——兴趣是路过看看，圈子是身份。')}>
        <Field label="圈子 / 派系（逗号分隔；选池资格 / 对家 / 站队同质性）">
          <input className={`${input} w-full`} value={form.factions} onChange={(e) => patch({ factions: e.target.value })} placeholder="如 二次元, coser" />
        </Field>
      </div>
      <div {...infoOn('它一开始就关注着谁（handle 名单）：谁是谁的老粉本来就是人设的一部分。模拟器起世界时把名单变成真实关注边——只补不删，跑起来自然长出的关注不会被洗掉。')}>
        <Field label="关注名单（逗号分隔的 @handle；开世界实体化成真实关注）">
          <input className={`${input} w-full`} value={form.follows} onChange={(e) => patch({ follows: e.target.value })} placeholder="如 manman_cos, benchlab_mai" />
        </Field>
      </div>
      <div {...infoOn('她开局就认识谁、什么温度（对象可以是真人玩家或别的 NPC）。好感 -100..100（冷/热），熟悉度 0..1（陌生/老熟人）。开世界只在这条关系还没有时播种一次——跑出来的感情不会被它覆盖。')}>
        <Field label="初始关系（她开局就认识谁；好感 -100..100 / 熟悉度 0..1）">
          {form.initialRelations.map((r, i) => (
            <div key={i} className="flex items-center gap-2 mb-1">
              <input
                className={`${input} w-40`}
                value={r.handle}
                placeholder="@handle（真人或 NPC）"
                onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, handle: e.target.value } : x)) })}
              />
              <label className="text-[11px] text-(--dim)">好感</label>
              <input
                type="number" min={-100} max={100} className={`${input} w-16`}
                value={r.affinity}
                onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, affinity: Number(e.target.value) } : x)) })}
              />
              <label className="text-[11px] text-(--dim)">熟悉</label>
              <input
                type="number" min={0} max={1} step={0.1} className={`${input} w-16`}
                value={r.salience}
                onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, salience: Number(e.target.value) } : x)) })}
              />
              <button type="button" className="text-(--dim) hover:text-(--pink) cursor-pointer" title="删除" onClick={() => patch({ initialRelations: form.initialRelations.filter((_, j) => j !== i) })}>
                <i className="ri-close-line" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="mt-0.5 px-2 py-0.5 rounded border border-(--border) text-(--dim) hover:text-(--text) cursor-pointer text-xs"
            onClick={() => patch({ initialRelations: [...form.initialRelations, { handle: '', affinity: 20, salience: 0.5 }] })}
          >
            <i className="ri-add-line" /> 加一条初始关系
          </button>
        </Field>
      </div>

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
          <Checkbox checked={form.customHours} onChange={(customHours) => patch({ customHours })}>
            <span className="text-xs">自定义活跃小时（覆盖作息型）</span>
          </Checkbox>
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
        <div className="flex items-center gap-2 mb-1">
          <span className="font-semibold text-xs">状态参数（运行值，写入立即生效）</span>
          <button className={btn} onClick={() => void loadRuntime()}>
            <i className="ri-refresh-line" /> 刷新
          </button>
        </div>
        {runtimeErr && <p className="text-(--dim) text-[11px]">读不到运行值：{runtimeErr}。模拟器在跑且驱动此账号时这里可看可改。</p>}
        {runtime && (
          <div className="space-y-1 max-w-xl">
            {runtime.params.map((p) => (
              <RuntimeParamRow
                key={p.name}
                p={p}
                onSet={async (name, value) => {
                  const res = await api('/api/npc-params/set', 'POST', { handle: profile.handle, name, value });
                  const d = (await res.json().catch(() => ({}))) as { ok?: boolean; value?: number; error?: string };
                  if (res.ok && d.ok) {
                    await loadRuntime();
                    return null;
                  }
                  return d.error ?? `后端 ${res.status}`;
                }}
              />
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-(--border) pt-2 text-(--dim) text-xs">
        数值 → 提示词材料的分档翻译在「下行桥编辑」面板里写（NPC 设计布局的右侧格）。
      </div>
    </div>
  );
}

/** 一行状态参数：现值可改（累积型）或只读（派生型由公式现算）。 */
function RuntimeParamRow({
  p,
  onSet,
}: {
  p: NpcParamsResponse['params'][number];
  onSet: (name: string, value: number) => Promise<string | null>;
}) {
  const shown = p.value === null ? '' : String(Math.round(p.value * 100) / 100);
  const [val, setVal] = useState(shown);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setVal(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  const editable = p.kind === 'cumulative';
  const dirty = editable && val.trim() !== shown;
  return (
    <div className="flex items-center gap-2">
      <span className="text-(--dim) text-[11px] w-20 shrink-0" title={p.name}>
        {p.displayName}
      </span>
      <input
        className={`${input} w-20`}
        value={val}
        disabled={!editable}
        onChange={(e) => {
          setVal(e.target.value);
          setErr(null);
        }}
      />
      <span className="text-(--dim) text-[10px] shrink-0">
        {p.range[0]}–{p.range[1]}
      </span>
      {editable ? (
        dirty && (
          <button
            className={btn}
            disabled={saving || !Number.isFinite(Number(val))}
            onClick={() => {
              setSaving(true);
              void onSet(p.name, Number(val))
                .then((e) => setErr(e))
                .finally(() => setSaving(false));
            }}
          >
            <i className="ri-check-line" /> 写入
          </button>
        )
      ) : (
        <span className="text-(--dim) text-[10px]">公式现算</span>
      )}
      {err && <span className="text-(--pink) text-[10px]">{err}</span>}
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
