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
import { Button, Checkbox, useI18n } from '@socialsim/ui';
import { reloadNpcProfiles } from '../../state/npc-bus.js';
import { usePoolsView, reloadPools } from '../../state/pools-bus.js';
import { infoOn } from '../../state/info-store.js';
import { traitRange } from '../bridge/expr-utils.js';
import { api } from './ui.js';

/**
 * 数值页：引擎用的旋钮。善恶/秩序双轴只呈现两个维度本身 + 实时显示「这数会被翻成哪句人话」，
 * 不再用「科普党」之类抽象代词。分档材料的编辑在「下行桥编辑」面板（BridgePanel）。
 */

type OverrideKey = 'postsPerActiveDay' | 'postRealizeProb' | 'reactLike' | 'reactRepost' | 'reactReply' | 'stanceTolerance';
// label 存 i18n 键，渲染时经 t() 取文案。
const OVERRIDE_FIELDS: { key: OverrideKey; label: string }[] = [
  { key: 'postsPerActiveDay', label: 'npc.numbers.override.postsPerActiveDay' },
  { key: 'postRealizeProb', label: 'npc.numbers.override.postRealizeProb' },
  { key: 'reactLike', label: 'npc.numbers.override.reactLike' },
  { key: 'reactRepost', label: 'npc.numbers.override.reactRepost' },
  { key: 'reactReply', label: 'npc.numbers.override.reactReply' },
  { key: 'stanceTolerance', label: 'npc.numbers.override.stanceTolerance' },
];

const ARCHETYPES: { value: PostingArchetype; label: string }[] = [
  { value: 'kol', label: 'npc.numbers.archetype.kol' },
  { value: 'active', label: 'npc.numbers.archetype.active' },
  { value: 'regular', label: 'npc.numbers.archetype.regular' },
  { value: 'lurker', label: 'npc.numbers.archetype.lurker' },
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
  const { t } = useI18n();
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
        setRuntimeErr(data.error ?? t('npc.numbers.runtime.backendErr', { status: res.status }));
      }
    } catch {
      setRuntime(null);
      setRuntimeErr(t('npc.numbers.runtime.simDown'));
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
        setMsg(t('npc.numbers.saveFail', { msg: d.error ?? res.status }));
        return;
      }
      setMsg(t('npc.numbers.saved'));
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
        <div {...infoOn(t('npc.numbers.drivingMode.info'))}>
          <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.drivingMode')}</label>
          <select className="ui-input w-40" value={form.drivingMode} onChange={(e) => patch({ drivingMode: e.target.value as DrivingMode })}>
            {DRIVING_MODES.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <div {...infoOn(t('npc.numbers.degradePolicy.info'))}>
          <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.degradePolicy')}</label>
          <select className="ui-input w-44" value={form.degradePolicy} onChange={(e) => patch({ degradePolicy: e.target.value as DegradePolicy })}>
            <option value="degrade">{t('npc.numbers.degradePolicy.degrade')}</option>
            <option value="silent">{t('npc.numbers.degradePolicy.silent')}</option>
          </select>
        </div>
        <div {...infoOn(t('npc.numbers.archetype.info'))}>
          <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.archetype')}</label>
          <select className="ui-input w-44" value={form.postingArchetype} onChange={(e) => patch({ postingArchetype: e.target.value as PostingArchetype })}>
            {ARCHETYPES.map((a) => (
              <option key={a.value} value={a.value}>
                {t(a.label)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.alignment')}</label>
        <div className="space-y-2 max-w-xl">
          <AxisSlider label={t('npc.numbers.axis.lawfulness')} value={form.lawfulness} hint={lawText} onChange={(lawfulness) => patch({ lawfulness })} />
          <AxisSlider label={t('npc.numbers.axis.morality')} value={form.morality} hint={moralText} onChange={(morality) => patch({ morality })} />
        </div>
      </div>

      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.traits')}</label>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 max-w-xl">
          {TRAIT_NAMES.map(({ key, zh }) => {
            const [lo, hi] = traitRange(key);
            const rt = runtime?.traits.find((tt) => tt.key === key);
            const derived = rt ? String(Math.round(rt.base * 100) / 100) : '';
            return (
              <div key={key} className="flex items-center gap-2">
                <span className="text-(--text-dim) text-[11px] w-20 shrink-0">{zh}</span>
                <input
                  className="ui-input w-20"
                  value={form.traitOverrides[key] ?? ''}
                  placeholder={derived || t('npc.numbers.traits.derived')}
                  onChange={(e) => patch({ traitOverrides: { ...form.traitOverrides, [key]: e.target.value } })}
                />
                <span className="text-(--text-dim) text-[10px] shrink-0">
                  {lo}–{hi}
                </span>
              </div>
            );
          })}
        </div>
        <p className="text-(--text-dim) text-[11px] mt-1">{t('npc.numbers.traits.hint')}</p>
      </div>

      <div {...infoOn(t('npc.numbers.interests.info'))}>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.interests')}</label>
        <input className="ui-input w-full" value={form.interests} onChange={(e) => patch({ interests: e.target.value })} placeholder={t('npc.numbers.interests.ph')} />
      </div>
      <div {...infoOn(t('npc.numbers.factions.info'))}>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.factions')}</label>
        <input className="ui-input w-full" value={form.factions} onChange={(e) => patch({ factions: e.target.value })} placeholder={t('npc.numbers.factions.ph')} />
      </div>
      <div {...infoOn(t('npc.numbers.follows.info'))}>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.follows')}</label>
        <input className="ui-input w-full" value={form.follows} onChange={(e) => patch({ follows: e.target.value })} placeholder={t('npc.numbers.follows.ph')} />
      </div>
      <div {...infoOn(t('npc.numbers.relations.info'))}>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.relations')}</label>
        {form.initialRelations.map((r, i) => (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input
              className="ui-input w-40"
              value={r.handle}
              placeholder={t('npc.numbers.relations.handlePh')}
              onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, handle: e.target.value } : x)) })}
            />
            <label className="text-[11px] text-(--text-dim)">{t('npc.numbers.relations.affinity')}</label>
            <input
              type="number" min={-100} max={100} className="ui-input w-16"
              value={r.affinity}
              onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, affinity: Number(e.target.value) } : x)) })}
            />
            <label className="text-[11px] text-(--text-dim)">{t('npc.numbers.relations.salience')}</label>
            <input
              type="number" min={0} max={1} step={0.1} className="ui-input w-16"
              value={r.salience}
              onChange={(e) => patch({ initialRelations: form.initialRelations.map((x, j) => (j === i ? { ...x, salience: Number(e.target.value) } : x)) })}
            />
            <button type="button" className="text-(--text-dim) hover:text-(--crit) cursor-pointer" title={t('npc.numbers.relations.remove')} onClick={() => patch({ initialRelations: form.initialRelations.filter((_, j) => j !== i) })}>
              <i className="ri-close-line" />
            </button>
          </div>
        ))}
        <button
          type="button"
          className="mt-0.5 px-2 py-0.5 rounded border border-(--border) text-(--text-dim) hover:text-(--text) cursor-pointer text-xs"
          onClick={() => patch({ initialRelations: [...form.initialRelations, { handle: '', affinity: 20, salience: 0.5 }] })}
        >
          <i className="ri-add-line" /> {t('npc.numbers.relations.add')}
        </button>
      </div>

      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.affinities')}</label>
        <datalist id="npc-aff-opts">
          {affinitySuggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {form.affinities.map((a, i) => (
          <div key={i} className="flex items-center gap-2 mb-1">
            <input
              className="ui-input w-44"
              list="npc-aff-opts"
              value={a.key}
              placeholder={t('npc.numbers.affinities.ph')}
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
            <Button size="sm" icon="ri-delete-bin-line" onClick={() => patch({ affinities: form.affinities.filter((_, j) => j !== i) })} />
          </div>
        ))}
        <Button size="sm" icon="ri-add-line" onClick={() => patch({ affinities: [...form.affinities, { key: '', weight: 1 }] })}>
          {t('npc.numbers.affinities.add')}
        </Button>
      </div>

      <div>
        <label className="block text-(--text-dim) text-[11px] mb-1">{t('npc.numbers.chronotype')}</label>
        <div className="flex items-center gap-3 flex-wrap">
          <select className="ui-input w-32" value={form.chronotype} onChange={(e) => patch({ chronotype: e.target.value as Chronotype })}>
            <option value="early">{t('npc.numbers.chronotype.early')}</option>
            <option value="balanced">{t('npc.numbers.chronotype.balanced')}</option>
            <option value="night">{t('npc.numbers.chronotype.night')}</option>
          </select>
          <Checkbox checked={form.customHours} onChange={(customHours) => patch({ customHours })}>
            <span className="text-xs">{t('npc.numbers.customHours')}</span>
          </Checkbox>
        </div>
        {form.customHours && (
          <div className="mt-2">
            <HourGrid hours={form.activeHours} onToggle={(h) => patch({ activeHours: form.activeHours.map((v, i) => (i === h ? (v > 0 ? 0 : 1) : v)) })} />
            <p className="text-(--text-dim) text-[11px] mt-1">{t('npc.numbers.hourGrid.hint')}</p>
          </div>
        )}
      </div>

      <div>
        <button className="text-(--text-dim) text-xs cursor-pointer" onClick={() => setShowAdv((v) => !v)}>
          <i className={showAdv ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} /> {t('npc.numbers.override.toggle')}
        </button>
        {showAdv && (
          <div className="grid grid-cols-2 gap-2 mt-2">
            {OVERRIDE_FIELDS.map((f) => (
              <div key={f.key}>
                <label className="block text-(--text-dim) text-[11px] mb-1">{t(f.label)}</label>
                <input
                  className="ui-input w-full"
                  value={form.overrides[f.key]}
                  placeholder={t('npc.numbers.override.auto')}
                  onChange={(e) => patch({ overrides: { ...form.overrides, [f.key]: e.target.value } })}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <Button variant="primary" size="sm" icon="ri-save-line" disabled={busy} onClick={() => void save()}>
          {t('npc.numbers.save')}
        </Button>
        {msg && <span className="text-(--text-dim) text-xs">{msg}</span>}
      </div>

      <div className="border-t border-(--border) pt-2">
        <div className="flex items-center gap-2 mb-1">
          <span className="font-semibold text-xs">{t('npc.numbers.runtime')}</span>
          <Button size="sm" icon="ri-refresh-line" onClick={() => void loadRuntime()}>
            {t('npc.numbers.refresh')}
          </Button>
        </div>
        {runtimeErr && <p className="text-(--text-dim) text-[11px]">{t('npc.numbers.runtime.err', { err: runtimeErr })}</p>}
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
                  return d.error ?? t('npc.numbers.runtime.backendErr', { status: res.status });
                }}
              />
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-(--border) pt-2 text-(--text-dim) text-xs">
        {t('npc.numbers.bottomNote')}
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
  onSet: (name: string, value: number | string) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const isEnum = p.kind === 'enum';
  const shown = p.value === null ? '' : typeof p.value === 'string' ? p.value : String(Math.round(p.value * 100) / 100);
  const [val, setVal] = useState(shown);
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setVal(shown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  const editable = p.kind === 'cumulative' || isEnum;
  const dirty = editable && val.trim() !== shown;

  // 枚举参数：现值下拉（候选值闭集），选即写入。
  if (isEnum) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-(--text-dim) text-[11px] w-20 shrink-0" title={p.name}>
          {p.displayName}
        </span>
        <select
          className="ui-input"
          value={shown}
          disabled={saving}
          onChange={(e) => {
            setSaving(true);
            setErr(null);
            void onSet(p.name, e.target.value)
              .then((er) => setErr(er))
              .finally(() => setSaving(false));
          }}
        >
          {(p.values ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
          {shown && !(p.values ?? []).includes(shown) && <option value={shown}>{shown}</option>}
        </select>
        <span className="text-(--text-dim) text-[10px]">{t('npc.numbers.runtime.enum')}</span>
        {err && <span className="text-(--crit) text-[10px]">{err}</span>}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-(--text-dim) text-[11px] w-20 shrink-0" title={p.name}>
        {p.displayName}
      </span>
      <input
        className="ui-input w-20"
        value={val}
        disabled={!editable}
        onChange={(e) => {
          setVal(e.target.value);
          setErr(null);
        }}
      />
      <span className="text-(--text-dim) text-[10px] shrink-0">
        {p.range[0]}–{p.range[1]}
      </span>
      {editable ? (
        dirty && (
          <Button
            size="sm"
            icon="ri-check-line"
            disabled={saving || !Number.isFinite(Number(val))}
            onClick={() => {
              setSaving(true);
              void onSet(p.name, Number(val))
                .then((e) => setErr(e))
                .finally(() => setSaving(false));
            }}
          >
            {t('npc.numbers.runtime.write')}
          </Button>
        )
      ) : (
        <span className="text-(--text-dim) text-[10px]">{t('npc.numbers.runtime.computed')}</span>
      )}
      {err && <span className="text-(--crit) text-[10px]">{err}</span>}
    </div>
  );
}

function AxisSlider({ label, value, hint, onChange }: { label: string; value: number; hint: string; onChange: (v: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-(--text-dim) text-[11px] w-32 shrink-0">{label}</span>
      <input type="range" min={-100} max={100} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-40" />
      <span className="text-xs w-10 text-right shrink-0">{value}</span>
      <span className="text-[11px] text-(--accent) truncate flex-1" title={hint}>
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
          className={`w-9 h-7 rounded border text-[10px] cursor-pointer ${v > 0 ? 'bg-(--accent) border-(--accent) text-white' : 'bg-(--card) border-(--border) text-(--text-dim)'}`}
        >
          {h}
        </button>
      ))}
    </div>
  );
}
