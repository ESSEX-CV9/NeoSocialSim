import { useEffect, useMemo, useState } from 'react';
import {
  LLM_ROLES,
  type LlmConfigFile,
  type LlmRoleId,
  type LlmWorldPolicy,
} from '@socialsim/shared';
import { btnPrimary, Checkbox, input } from '../ui.js';
import type { LlmConfigApi } from './api.js';
import { makeT, type Locale, type Messages, type TFn } from './i18n.js';

/**
 * LLM「档位与调用环节」面板（从 LlmConfigPanel 拆出，设计见 tmp-编辑器小改清单 #4）：
 * 模型档位（High/Low）+ 各调用环节选档/指定模型 + 看图能力。全局设定与本世界覆盖各自保存。
 * 与「LLM 接入配置」面板共用同一份 llm-config：本面板只碰 highModel/lowModel/roles/media 四项，
 * 存全局前先拉最新配置只覆盖这四项（不动 providers/usdToCny），避免两面板互相覆盖存档。
 * studio 暂不消费（用户另议）；编辑器把它与「用量」放同组两标签。
 */

const M: Messages = {
  'zh-CN': {
    loading: '加载 LLM 配置…',
    title: '档位与调用环节',
    unsaved: '● 未保存',
    loading2: '加载中…',
    'tier.desc': '模型档位：High 给重要任务、Low 给高频的轻量任务；调用环节未单独指定时按档位取模型',
    'tier.unselected': '（未选）',
    'tier.followGlobal': '跟随全局（当前：{cur}）',
    'roles.desc': '调用环节：模拟器里每一类用到大模型的工作，各选档位或指定具体模型',
    'tier.high': 'High 档',
    'tier.low': 'Low 档',
    'role.default': '默认（{tier}）',
    'vision.title': '看图能力',
    'vision.globalDesc': '两项默认关闭；所有世界共用，切「本世界」可单独覆盖',
    'vision.worldDesc': '只对这个世界生效；未覆盖的项跟随全局设定',
    'vision.model': '看图用的模型',
    'vision.noModel': '暂无能看图的模型',
    'vision.oldTierOption': '{tier}（旧设置，请改选具体模型）',
    'vision.notMarked': '{label}（未勾能看图，将不可用）',
    'vision.globalNotSelected': '未选择',
    'vision.enabledMark': '（能看图）',
    'media.clearOverride': '清除覆盖，跟随全局',
    'media.followingGlobal': '跟随全局中',
    'media.unselected': '（未选择）',
    'scope.global': '全局设定',
    'scope.world': '本世界',
    'scope.worldNamed': '本世界（{name}）',
    'scope.globalDesc': '所有世界共用；切「本世界」可逐项覆盖',
    'scope.worldDesc': '只对这个世界生效；未覆盖的项跟随全局设定',
    'policy.save': '保存本世界设置',
    'policy.saving': '保存中…',
    'policy.saved': '已保存本世界策略，模拟器自动热载。',
    'policy.loadFail': '读取世界策略失败，按"全部跟随全局"显示',
    'policy.saveFail': '保存失败：{e}',
    'save.global': '保存全局设定',
    'save.saving': '保存中…',
    'save.saved': '全局已保存 ✓',
    'save.hint': '全局设定与本世界设置各自保存；保存后模拟器自动加载，无需重启',
    'notice.loadFail': '读取配置失败：{e}',
    'notice.saved': '已保存，模拟器约 1 秒内自动加载新配置，无需重启。',
    'notice.saveFail': '保存失败：{e}',
    'switch.caption': '选图前生成图片描述',
    'switch.captionDesc': '——由下面选定的看图模型给候选图生成文字说明，供不能看图的模型选图时参考',
    'switch.direct': '内容生成模型直接看图',
    'switch.directDesc': '——内容生成环节所用模型勾了「能看图」时，候选图直接以图片发给它，由它亲自看图选图',
  },
  en: {
    loading: 'Loading LLM config…',
    title: 'Tiers & call roles',
    unsaved: '● Unsaved',
    loading2: 'Loading…',
    'tier.desc': 'Model tiers: High for important tasks, Low for frequent lightweight ones; roles without a specific model use the tier',
    'tier.unselected': '(none)',
    'tier.followGlobal': 'Follow global (current: {cur})',
    'roles.desc': 'Call roles: each kind of LLM work in the simulator picks a tier or a specific model',
    'tier.high': 'High',
    'tier.low': 'Low',
    'role.default': 'Default ({tier})',
    'vision.title': 'Vision',
    'vision.globalDesc': 'Both off by default; shared by all worlds, switch to “This world” to override',
    'vision.worldDesc': 'Applies to this world only; unset items follow global',
    'vision.model': 'Vision model',
    'vision.noModel': 'No vision-capable model yet',
    'vision.oldTierOption': '{tier} (old setting, please pick a specific model)',
    'vision.notMarked': '{label} (not marked as vision, will be unavailable)',
    'vision.globalNotSelected': 'not selected',
    'vision.enabledMark': ' (vision)',
    'media.clearOverride': 'Clear override, follow global',
    'media.followingGlobal': 'following global',
    'media.unselected': '(none)',
    'scope.global': 'Global',
    'scope.world': 'This world',
    'scope.worldNamed': 'This world ({name})',
    'scope.globalDesc': 'Shared by all worlds; switch to “This world” to override per item',
    'scope.worldDesc': 'Applies to this world only; unset items follow global',
    'policy.save': 'Save this world',
    'policy.saving': 'Saving…',
    'policy.saved': 'World policy saved; simulator hot-reloads automatically.',
    'policy.loadFail': 'Failed to read world policy; showing “follow global for all”.',
    'policy.saveFail': 'Save failed: {e}',
    'save.global': 'Save global',
    'save.saving': 'Saving…',
    'save.saved': 'Global saved ✓',
    'save.hint': 'Global and per-world settings save separately; simulator loads automatically, no restart',
    'notice.loadFail': 'Failed to read config: {e}',
    'notice.saved': 'Saved; simulator loads the new config within ~1s, no restart.',
    'notice.saveFail': 'Save failed: {e}',
    'switch.caption': 'Caption images before picking',
    'switch.captionDesc': '— the selected vision model captions candidate images so non-vision models can pick by text',
    'switch.direct': 'Content model sees images directly',
    'switch.directDesc': '— when the content model is marked vision, candidate images are sent to it directly to pick',
  },
};

const MEDIA_SWITCHES: Array<{ key: 'captionEnabled' | 'directVision'; labelKey: string; descKey: string }> = [
  { key: 'captionEnabled', labelKey: 'switch.caption', descKey: 'switch.captionDesc' },
  { key: 'directVision', labelKey: 'switch.direct', descKey: 'switch.directDesc' },
];

const lbl = 'text-[11px] text-(--text-dim)';

export function LlmRolesPanel({ api, activeWorld, locale }: { api: LlmConfigApi; activeWorld: { id: string; name: string } | null; locale: Locale }) {
  const t = useMemo<TFn>(() => makeT(M, locale), [locale]);
  const worldId = activeWorld?.id ?? '';
  const worldName = activeWorld?.name ?? '';
  const [cfg, setCfg] = useState<LlmConfigFile | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [scope, setScope] = useState<'global' | 'world'>('global');
  const [visionScope, setVisionScope] = useState<'global' | 'world'>('global');
  const [policy, setPolicy] = useState<LlmWorldPolicy | null>(null);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyMsg, setPolicyMsg] = useState<string | null>(null);

  useEffect(() => {
    void api
      .getConfig()
      .then((c: Partial<LlmConfigFile>) => {
        setCfg({
          providers: c.providers ?? [], highModel: c.highModel ?? '', lowModel: c.lowModel ?? '',
          roles: c.roles ?? {}, media: c.media ?? {},
          ...(typeof c.usdToCny === 'number' ? { usdToCny: c.usdToCny } : {}),
        });
      })
      .catch((e) => {
        setCfg({ providers: [], highModel: '', lowModel: '', roles: {}, media: {} });
        setNotice({ kind: 'error', text: t('notice.loadFail', { e: String(e) }) });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!worldId) return;
    setPolicy(null);
    setPolicyDirty(false);
    setPolicyMsg(null);
    void api
      .getPolicy()
      .then((p) => setPolicy(p ?? {}))
      .catch(() => {
        setPolicy({});
        setPolicyMsg(t('policy.loadFail'));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worldId]);

  if (!cfg) return <div className="p-3 text-sm text-(--text-dim)">{t('loading')}</div>;

  const mutate = (fn: (c: LlmConfigFile) => LlmConfigFile) => {
    setCfg((c) => (c ? fn(c) : c));
    setDirty(true);
  };
  const modelOptions = cfg.providers.flatMap((p) => p.models.map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}${m.vision ? t('vision.enabledMark') : ''}` })));
  const visionOptions = cfg.providers.flatMap((p) => p.models.filter((m) => m.vision === true).map((m) => ({ ref: `${p.id}|${m.id}`, label: `${p.name} / ${m.label || m.id}` })));
  const modelLabel = (ref: string | undefined): string => (ref ? modelOptions.find((o) => o.ref === ref)?.label ?? ref : t('media.unselected'));
  const setRole = (id: LlmRoleId, v: string) =>
    mutate((c) => {
      const roles = { ...(c.roles ?? {}) };
      if (v) roles[id] = v;
      else delete roles[id];
      return { ...c, roles };
    });
  const globalRoleLabel = (id: LlmRoleId): string => {
    const meta = LLM_ROLES.find((r) => r.id === id)!;
    const v = cfg.roles?.[id];
    if (!v) return t('role.default', { tier: meta.defaultChoice === 'high' ? t('tier.high') : t('tier.low') });
    if (v === 'high') return t('tier.high');
    if (v === 'low') return t('tier.low');
    return modelLabel(v);
  };

  const mutatePolicy = (fn: (p: LlmWorldPolicy) => LlmWorldPolicy) => {
    setPolicy((p) => fn(p ?? {}));
    setPolicyDirty(true);
    setPolicyMsg(null);
  };
  const setPolicyTier = (k: 'highModel' | 'lowModel', v: string) =>
    mutatePolicy((p) => {
      const next = { ...p };
      if (v) next[k] = v;
      else delete next[k];
      return next;
    });
  const setPolicyRole = (id: LlmRoleId, v: string) =>
    mutatePolicy((p) => {
      const roles = { ...(p.roles ?? {}) };
      if (v) roles[id] = v;
      else delete roles[id];
      const next = { ...p };
      if (Object.keys(roles).length) next.roles = roles;
      else delete next.roles;
      return next;
    });
  const setPolicyMedia = (key: 'captionEnabled' | 'directVision', v: boolean | undefined) =>
    mutatePolicy((p) => {
      const media = { ...(p.media ?? {}) };
      if (v === undefined) delete media[key];
      else media[key] = v;
      const next = { ...p };
      if (Object.keys(media).length) next.media = media;
      else delete next.media;
      return next;
    });
  const savePolicy = async () => {
    setPolicyBusy(true);
    setPolicyMsg(null);
    try {
      await api.savePolicy(policy ?? {});
      setPolicyDirty(false);
      setPolicyMsg(t('policy.saved'));
    } catch (e) {
      setPolicyMsg(t('policy.saveFail', { e: String(e) }));
    } finally {
      setPolicyBusy(false);
    }
  };

  /** 存全局：只覆盖 highModel/lowModel/roles/media；先拉最新配置带上 providers/usdToCny 一起整存，不覆盖 provider 面板的改动。 */
  const onSaveGlobal = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const latest = await api.getConfig().catch(() => cfg);
      await api.saveConfig({
        ...latest,
        providers: latest.providers ?? [],
        highModel: cfg.highModel, lowModel: cfg.lowModel, roles: cfg.roles ?? {}, media: cfg.media ?? {},
      });
      setDirty(false);
      setNotice({ kind: 'ok', text: t('notice.saved') });
    } catch (e) {
      setNotice({ kind: 'error', text: t('notice.saveFail', { e: String(e) }) });
    } finally {
      setBusy(false);
    }
  };

  const gv = cfg.roles?.vision;
  const globalVisionLabel = gv && gv !== 'high' && gv !== 'low' ? modelLabel(gv) : t('vision.globalNotSelected');

  const scopeToggle = (value: 'global' | 'world', onChange: (s: 'global' | 'world') => void) => (
    <div className="flex shrink-0 rounded-lg overflow-hidden border border-(--border)">
      {(['global', 'world'] as const).map((s) => (
        <button
          key={s}
          className={`px-3 py-1 text-xs whitespace-nowrap cursor-pointer disabled:opacity-50 ${value === s ? 'bg-(--accent) text-white' : 'bg-(--card) text-(--text)'}`}
          disabled={s === 'world' && !worldId}
          onClick={() => onChange(s)}
        >
          {s === 'global' ? t('scope.global') : worldName || worldId ? t('scope.worldNamed', { name: worldName || worldId }) : t('scope.world')}
        </button>
      ))}
    </div>
  );

  const policySaveControls = (
    <>
      {policyDirty && <span className="text-(--accent-2) text-[11px]">●</span>}
      <button className={`${btnPrimary} ml-auto`} disabled={policyBusy || !policyDirty || !policy} onClick={() => void savePolicy()}>
        {policyBusy ? t('policy.saving') : t('policy.save')}
      </button>
    </>
  );
  const policyMsgLine = policyMsg && (
    <div className="text-[11px]" style={{ color: policyMsg === t('policy.saved') ? 'var(--good)' : 'var(--accent-2)' }}>{policyMsg}</div>
  );

  const visionSelect = (value: string, onChange: (v: string) => void, emptyLabel: string) => {
    const listed = visionOptions.map((o) => o.ref);
    const empty = visionOptions.length === 0 && !value;
    return (
      <div className="flex items-center gap-2 pl-5">
        <span className={`${lbl} shrink-0`}>{t('vision.model')}</span>
        <select className={`${input} flex-1 disabled:opacity-60`} value={value} disabled={empty} onChange={(e) => onChange(e.target.value)}>
          <option value="">{empty ? t('vision.noModel') : emptyLabel}</option>
          {visionOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
          {value && !listed.includes(value) && (
            <option value={value}>
              {value === 'high' || value === 'low'
                ? t('vision.oldTierOption', { tier: value === 'high' ? t('tier.high') : t('tier.low') })
                : t('vision.notMarked', { label: modelLabel(value) })}
            </option>
          )}
        </select>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="px-3 py-2 border-b border-(--border) text-xs flex flex-wrap items-center gap-2">
        <span className="whitespace-nowrap"><i className="ri-node-tree" /> {t('title')}</span>
        {(dirty || policyDirty) && <span className="text-(--accent-2) text-[11px] whitespace-nowrap">{t('unsaved')}</span>}
      </div>

      {notice && (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs" style={{ borderColor: notice.kind === 'error' ? 'var(--accent-2)' : 'var(--good)', color: notice.kind === 'error' ? 'var(--accent-2)' : 'var(--good)' }}>
          <span className="flex-1">{notice.text}</span>
          <button className="cursor-pointer opacity-70 hover:opacity-100" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* 档位 + 调用环节 */}
        <div className="rounded-lg border border-(--border) bg-(--surface) p-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {scopeToggle(scope, setScope)}
            <span className={`${lbl} flex-1 min-w-32`}>{scope === 'global' ? t('scope.globalDesc') : t('scope.worldDesc')}</span>
            {scope === 'world' && policySaveControls}
          </div>
          {scope === 'world' && policyMsgLine}
          {scope === 'world' && !policy && worldId && <div className={lbl}>{t('loading2')}</div>}
          {(scope === 'global' || policy) && (
            <>
              <div className={lbl}>{t('tier.desc')}</div>
              {(['highModel', 'lowModel'] as const).map((k) => (
                <div key={k} className="flex items-center gap-2">
                  <span className={`${lbl} w-10`}>{k === 'highModel' ? 'High' : 'Low'}</span>
                  <select className={`${input} flex-1`} value={scope === 'global' ? cfg[k] : policy?.[k] ?? ''} onChange={(e) => (scope === 'global' ? mutate((c) => ({ ...c, [k]: e.target.value })) : setPolicyTier(k, e.target.value))}>
                    <option value="">{scope === 'global' ? t('tier.unselected') : t('tier.followGlobal', { cur: modelLabel(cfg[k]) })}</option>
                    {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                  </select>
                </div>
              ))}
              <div className={`${lbl} pt-1 border-t border-(--border)`}>{t('roles.desc')}</div>
              {LLM_ROLES.filter((r) => r.id !== 'vision').map((r) => (
                <div key={r.id} className="flex items-center gap-2">
                  <span className={`${lbl} w-16 shrink-0`} title={r.description}>{r.name}</span>
                  <select className={`${input} flex-1`} value={scope === 'global' ? cfg.roles?.[r.id] ?? '' : policy?.roles?.[r.id] ?? ''} onChange={(e) => (scope === 'global' ? setRole(r.id, e.target.value) : setPolicyRole(r.id, e.target.value))}>
                    <option value="">{scope === 'global' ? t('role.default', { tier: r.defaultChoice === 'high' ? t('tier.high') : t('tier.low') }) : t('tier.followGlobal', { cur: globalRoleLabel(r.id) })}</option>
                    <option value="high">{t('tier.high')}</option>
                    <option value="low">{t('tier.low')}</option>
                    {modelOptions.map((o) => <option key={o.ref} value={o.ref}>{o.label}</option>)}
                  </select>
                </div>
              ))}
            </>
          )}
        </div>

        {/* 看图能力 */}
        <div className="rounded-lg border border-(--border) bg-(--surface) p-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold shrink-0 whitespace-nowrap">{t('vision.title')}</span>
            {scopeToggle(visionScope, setVisionScope)}
            {visionScope === 'world' && policySaveControls}
          </div>
          <div className={lbl}>{visionScope === 'global' ? t('vision.globalDesc') : t('vision.worldDesc')}</div>
          {visionScope === 'world' && policyMsgLine}
          {visionScope === 'world' && !policy && worldId && <div className={lbl}>{t('loading2')}</div>}
          {(visionScope === 'global' || policy) &&
            MEDIA_SWITCHES.map((s) => {
              const effective = visionScope === 'global' ? cfg.media?.[s.key] === true : (policy?.media?.[s.key] ?? cfg.media?.[s.key]) === true;
              const overridden = visionScope === 'world' && policy?.media?.[s.key] !== undefined;
              return (
                <div key={s.key} className="space-y-1">
                  <div className="flex items-start gap-2">
                    <Checkbox className="items-start" checked={effective} onChange={(on) => (visionScope === 'global' ? mutate((c) => ({ ...c, media: { ...(c.media ?? {}), [s.key]: on } })) : setPolicyMedia(s.key, on))}>
                      <span className="text-xs">{t(s.labelKey)}<span className={lbl}>{t(s.descKey)}</span></span>
                    </Checkbox>
                    {visionScope === 'world' &&
                      (overridden ? (
                        <button className="text-[11px] text-(--accent) cursor-pointer hover:underline shrink-0" onClick={() => setPolicyMedia(s.key, undefined)}>{t('media.clearOverride')}</button>
                      ) : (
                        <span className="text-[11px] text-(--text-dim) opacity-70 shrink-0">{t('media.followingGlobal')}</span>
                      ))}
                  </div>
                  {s.key === 'captionEnabled' &&
                    (visionScope === 'global'
                      ? visionSelect(cfg.roles?.vision ?? '', (v) => setRole('vision', v), t('media.unselected'))
                      : visionSelect(policy?.roles?.vision ?? '', (v) => setPolicyRole('vision', v), t('tier.followGlobal', { cur: globalVisionLabel })))}
                </div>
              );
            })}
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button className={btnPrimary} disabled={busy || !dirty} onClick={() => void onSaveGlobal()}>
          {busy ? t('save.saving') : dirty ? t('save.global') : t('save.saved')}
        </button>
        <span className={lbl}>{t('save.hint')}</span>
      </div>
    </div>
  );
}
