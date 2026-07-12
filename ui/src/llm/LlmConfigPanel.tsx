import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  DEFAULT_USD_TO_CNY,
  LLM_ROLES,
  lookupPriceTable,
  type LlmCallParams,
  type LlmConfigFile,
  type LlmDialect,
  type LlmModelEntry,
  type LlmPriceTable,
  type LlmPricing,
  type LlmProviderBudget,
  type LlmProviderEntry,
  type LlmReasoningEffort,
  type LlmRoleId,
  type LlmWorldPolicy,
} from '@socialsim/shared';
import { btn, btnPrimary, Checkbox, input } from '../ui.js';
import type { LlmConfigApi } from './api.js';
import { makeT, type Locale, type Messages, type TFn } from './i18n.js';

type Provider = LlmProviderEntry;
type LlmConfig = LlmConfigFile;

const M: Messages = {
  'zh-CN': {
    loading: '加载 LLM 配置…',
    title: 'LLM 接入配置',
    unsaved: '● 未保存',
    usdRate: '美元汇率',
    'usdRate.title': '美元计价的模型折算成元用（资费估算与预算判断）；留空用缺省',
    saveHintTop: '保存后立即生效，无需重启模拟器',
    addProvider: '+ 添加供应商',
    noProviders: '还没有供应商',
    unnamed: '（未命名）',
    'provider.new': '新供应商',
    modelsSuffix: '{n} 模型',
    displayName: '显示名',
    apiProtocol: 'API 协议',
    deleteProvider: '✕ 删除',
    'deleteProvider.title': '删除该供应商',
    baseUrlEmpty: '留空 = 用该协议的官方地址',
    'apiKey.title': '已保存的 Key 以掩码回显；不修改则保存时保留原 Key',
    show: '显示',
    hide: '隐藏',
    'budget.summary': '预算（这一家的花销上限；超限自动停用这家、还有额度的家顶上）',
    'budget.set': ' · 每日 {d} / 总额 {t}',
    'budget.unset': ' · 未设',
    unlimited: '不限',
    'budget.dailyLimit': '每日上限（元）',
    'budget.dailyTitle': '按真实自然日的估算花销；到线这家当天停用，过 0 点自动恢复',
    'budget.totalLimit': '总额上限（元）',
    'budget.totalTitle': '自「累计起点」以来的估算花销；到线这家停用，调大或重置累计即恢复',
    'budget.sinceLabel': '累计起点',
    'budget.allHistory': '（全部历史）',
    'budget.reset': '重置累计',
    'budget.resetTitle': '把总额的累计起点重置到现在（相当于给这家重新开一池额度）',
    'budget.note': '金额按估算口径（模型价 × token）；未定价的模型不计钱、也进不了预算判断。',
    'headers.summary': '自定义请求头（走网关/中转需要额外请求头时用）',
    'headers.count': ' · {n} 条',
    'headers.name': '请求头名',
    'headers.value': '值',
    'headers.add': '+ 加请求头',
    'defaults.summary': '供应商默认参数（该供应商全部模型的默认，模型级可覆盖）',
    'params.common': '常用参数',
    'params.advanced': '更多参数',
    'models.label': '模型（{n}）',
    'models.fetch': '拉取模型',
    'models.manualAdd': '+ 手动添加',
    'models.test': '测试连接',
    'models.testing': '测试中…',
    'model.idPlaceholder': '模型 id',
    'price.officialPrefix': '参考价≈',
    'price.unpriced': '未定价',
    'model.priceTitle': '每百万 token 的 输入价/输出价，仅供本地花销估算与预算判断用——本工具不向你计费。灰色参考价=没填时按各家官方牌价估算；展开「参数」可填实际价（走网关/代理商时）',
    'model.canVision': '能看图',
    'model.visionTitle': '能力标记：这个模型能接收图片输入（图片描述环节与「内容生成模型直接看图」的前提）',
    'model.params': '参数',
    'model.paramsTitle': '该模型专属的参数覆盖与价格',
    'price.perM': '价格（每百万 token）',
    'price.input': '输入',
    'price.output': '输出',
    'currency.cny': '元',
    'currency.usd': '美元',
    'currency.title': '计价币种（美元按顶栏汇率折算成元）',
    'price.adopt': '采用官方价',
    'price.adoptTitle': '采用官方牌价（{c}{i}/{o}，截至 {asOf}）到这里再按需改——走网关/代理商价格不同时自己填',
    'price.unpricedNote': '未定价：用量只显示 token 不显示钱，也进不了预算判断',
    'provider.pickHint': '左侧选择一个供应商，或点「+ 添加供应商」。',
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
    'save.global': '保存全局设定',
    'save.saving': '保存中…',
    'save.saved': '全局已保存 ✓',
    'save.hint': '全局设定与本世界设置各自保存；保存后模拟器自动加载，无需重启',
    'notice.loadFail': '读取配置失败：{e}',
    'notice.saved': '已保存，模拟器约 1 秒内自动加载新配置，无需重启。',
    'notice.saveFail': '保存失败：{e}',
    'fetch.fail': '「{name}」拉取模型失败：{reason}——检查 Key / 地址 / 网络',
    'fetch.empty': '返回为空',
    'fetch.failGeneric': '拉取模型失败：{e}',
    'test.ok': '连通 ✓ {model}（{ms} ms）',
    'test.fail': '失败：{e}',
    'test.unknownErr': '未知错误',
    'pick.title': '「{name}」拉取到 {n} 个模型，勾选要加入的',
    'pick.added': '已加入 {n} 个模型，保存后生效。',
    'params.useDefault': '使用服务方默认值',
    'param.stream': '流式输出',
    'param.streamOn': '已开启：以流式接收，长回复更不容易被网关中断',
    'param.streamTitle': '流式接收后聚合，结果与非流式相同',
    'param.timeout': '超时 (ms)',
    'param.retries': '自动重试',
    'param.retriesTitle': '仅对限流、服务端故障与网络错误重试；不启用 = 不重试',
    'param.temp': '温度',
    'param.maxOut': '最大输出',
    'param.maxOutTitle': '输出上限的默认值；各调用环节自带的上限优先',
    'param.effort': '思考强度',
    'param.effortTitle': '支持推理的模型才生效；none = 关闭思考',
    'param.strict': '严格工具模式',
    'param.strictOn': '已开启：要求 API 严格校验工具参数格式（Google 协议不支持，忽略）',
    'pick.searchPlaceholder': '搜索模型 id…',
    'pick.selectAll': '全选',
    'pick.clear': '清空',
    'pick.inList': '已在列表',
    'pick.noMatch': '没有匹配的模型',
    'pick.summary': '共 {total} 个，已选 {sel} 个',
    'common.cancel': '取消',
    'pick.addSelected': '加入所选',
    'dialect.openai': 'OpenAI 兼容协议',
    'dialect.openaiResponses': 'OpenAI Responses 协议',
    'dialect.anthropic': 'Anthropic 协议',
    'dialect.google': 'Google 协议',
    'switch.caption': '选图前生成图片描述',
    'switch.captionDesc': '——由下面选定的看图模型给候选图生成文字说明，供不能看图的模型选图时参考',
    'switch.direct': '内容生成模型直接看图',
    'switch.directDesc': '——内容生成环节所用模型勾了「能看图」时，候选图直接以图片发给它，由它亲自看图选图',
  },
  en: {
    loading: 'Loading LLM config…',
    title: 'LLM providers',
    unsaved: '● Unsaved',
    usdRate: 'USD rate',
    'usdRate.title': 'Convert USD-priced models to CNY (for cost estimate & budget). Blank = default.',
    saveHintTop: 'Takes effect immediately on save; no simulator restart needed',
    addProvider: '+ Add provider',
    noProviders: 'No providers yet',
    unnamed: '(unnamed)',
    'provider.new': 'New provider',
    modelsSuffix: '{n} models',
    displayName: 'Display name',
    apiProtocol: 'API protocol',
    deleteProvider: '✕ Delete',
    'deleteProvider.title': 'Delete this provider',
    baseUrlEmpty: 'Blank = official URL for this protocol',
    'apiKey.title': 'Saved key shown masked; leave unchanged to keep the original on save',
    show: 'Show',
    hide: 'Hide',
    'budget.summary': 'Budget (spend cap for this provider; over cap it is disabled and others with quota take over)',
    'budget.set': ' · daily {d} / total {t}',
    'budget.unset': ' · not set',
    unlimited: 'unlimited',
    'budget.dailyLimit': 'Daily cap (CNY)',
    'budget.dailyTitle': 'Estimated spend per real calendar day; on hit, disabled for the day, restored at midnight',
    'budget.totalLimit': 'Total cap (CNY)',
    'budget.totalTitle': 'Estimated spend since the start point; on hit, disabled; raise or reset to restore',
    'budget.sinceLabel': 'Since',
    'budget.allHistory': '(all history)',
    'budget.reset': 'Reset',
    'budget.resetTitle': 'Reset the total start point to now (a fresh quota pool for this provider)',
    'budget.note': 'Amounts are estimates (model price × tokens); unpriced models are not counted and skip budget checks.',
    'headers.summary': 'Custom request headers (for gateways / relays that need extra headers)',
    'headers.count': ' · {n}',
    'headers.name': 'Header name',
    'headers.value': 'Value',
    'headers.add': '+ Add header',
    'defaults.summary': 'Provider default params (defaults for all its models; overridable per model)',
    'params.common': 'Common params',
    'params.advanced': 'More params',
    'models.label': 'Models ({n})',
    'models.fetch': 'Fetch models',
    'models.manualAdd': '+ Add manually',
    'models.test': 'Test connection',
    'models.testing': 'Testing…',
    'model.idPlaceholder': 'Model id',
    'price.officialPrefix': 'ref.≈',
    'price.unpriced': 'unpriced',
    'model.priceTitle': 'Input/output price per 1M tokens — only for local cost estimates & budget checks; this tool does not bill you. Grey ref. = estimated from each vendor’s list price when blank; expand Params to fill actual price (gateway/reseller).',
    'model.canVision': 'Vision',
    'model.visionTitle': 'Capability flag: this model accepts image input (prerequisite for image captioning and “content model sees images directly”)',
    'model.params': 'Params',
    'model.paramsTitle': 'Per-model param overrides and price',
    'price.perM': 'Price (per 1M tokens)',
    'price.input': 'In',
    'price.output': 'Out',
    'currency.cny': 'CNY',
    'currency.usd': 'USD',
    'currency.title': 'Pricing currency (USD converted to CNY by the top-bar rate)',
    'price.adopt': 'Use official',
    'price.adoptTitle': 'Adopt the official list price ({c}{i}/{o}, as of {asOf}) then tweak — fill your own for gateways/resellers',
    'price.unpricedNote': 'Unpriced: usage shows tokens only, no cost, and skips budget checks',
    'provider.pickHint': 'Pick a provider on the left, or click “+ Add provider”.',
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
    'save.global': 'Save global',
    'save.saving': 'Saving…',
    'save.saved': 'Global saved ✓',
    'save.hint': 'Global and per-world settings save separately; simulator loads automatically, no restart',
    'notice.loadFail': 'Failed to read config: {e}',
    'notice.saved': 'Saved; simulator loads the new config within ~1s, no restart.',
    'notice.saveFail': 'Save failed: {e}',
    'fetch.fail': '“{name}” failed to fetch models: {reason} — check key / URL / network',
    'fetch.empty': 'empty response',
    'fetch.failGeneric': 'Failed to fetch models: {e}',
    'test.ok': 'Connected ✓ {model} ({ms} ms)',
    'test.fail': 'Failed: {e}',
    'test.unknownErr': 'unknown error',
    'pick.title': '“{name}” fetched {n} models; check the ones to add',
    'pick.added': 'Added {n} models; effective after save.',
    'params.useDefault': 'Use provider default',
    'param.stream': 'Streaming',
    'param.streamOn': 'On: receive as a stream; long replies less likely cut off by gateways',
    'param.streamTitle': 'Streamed then aggregated; result identical to non-streaming',
    'param.timeout': 'Timeout (ms)',
    'param.retries': 'Auto retry',
    'param.retriesTitle': 'Retries only rate-limit, server and network errors; off = no retry',
    'param.temp': 'Temperature',
    'param.maxOut': 'Max output',
    'param.maxOutTitle': 'Default output cap; per-role caps take precedence',
    'param.effort': 'Reasoning effort',
    'param.effortTitle': 'Only affects reasoning models; none = thinking off',
    'param.strict': 'Strict tools',
    'param.strictOn': 'On: require the API to strictly validate tool arg schema (Google protocol ignores it)',
    'pick.searchPlaceholder': 'Search model id…',
    'pick.selectAll': 'All',
    'pick.clear': 'Clear',
    'pick.inList': 'in list',
    'pick.noMatch': 'No matching model',
    'pick.summary': '{total} total, {sel} selected',
    'common.cancel': 'Cancel',
    'pick.addSelected': 'Add selected',
    'dialect.openai': 'OpenAI-compatible',
    'dialect.openaiResponses': 'OpenAI Responses',
    'dialect.anthropic': 'Anthropic',
    'dialect.google': 'Google',
    'switch.caption': 'Caption images before picking',
    'switch.captionDesc': '— the selected vision model captions candidate images so non-vision models can pick by text',
    'switch.direct': 'Content model sees images directly',
    'switch.directDesc': '— when the content model is marked vision, candidate images are sent to it directly to pick',
  },
};

const DIALECTS: Array<{ value: LlmDialect; labelKey: string }> = [
  { value: 'openai', labelKey: 'dialect.openai' },
  { value: 'openai-responses', labelKey: 'dialect.openaiResponses' },
  { value: 'anthropic', labelKey: 'dialect.anthropic' },
  { value: 'google', labelKey: 'dialect.google' },
];

const EFFORTS: LlmReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

const MEDIA_SWITCHES: Array<{ key: 'captionEnabled' | 'directVision'; labelKey: string; descKey: string }> = [
  { key: 'captionEnabled', labelKey: 'switch.caption', descKey: 'switch.captionDesc' },
  { key: 'directVision', labelKey: 'switch.direct', descKey: 'switch.directDesc' },
];

const newId = (): string => globalThis.crypto?.randomUUID?.() ?? `p${Math.random().toString(36).slice(2, 10)}`;
const lbl = 'text-[11px] text-(--text-dim)';

/** 参数集编辑（供应商默认与模型覆盖同一套控件）：每项 = 启用开关 + 值。 */
function ParamsEditor({ value, onChange, t }: { value: LlmCallParams | undefined; onChange: (p: LlmCallParams | undefined) => void; t: TFn }) {
  const p = value ?? {};
  const set = (patch: Partial<LlmCallParams>, removeKey?: keyof LlmCallParams) => {
    const next: LlmCallParams = { ...p, ...patch };
    if (removeKey) delete next[removeKey];
    onChange(Object.keys(next).length ? next : undefined);
  };
  const row = (key: keyof LlmCallParams, label: string, control: ReactNode, defaultVal: LlmCallParams[keyof LlmCallParams], hint?: string) => {
    const enabled = p[key] !== undefined;
    return (
      <div className="flex items-center gap-2" key={key}>
        <Checkbox className="w-32 shrink-0" checked={enabled} title={hint} onChange={(on) => (on ? set({ [key]: defaultVal } as Partial<LlmCallParams>) : set({}, key))}>
          <span className={lbl}>{label}</span>
        </Checkbox>
        {enabled ? control : <span className="text-[11px] text-(--text-dim) opacity-60">{t('params.useDefault')}</span>}
      </div>
    );
  };
  const num = (key: keyof LlmCallParams, step: number, min?: number, max?: number) => (
    <input
      className={`${input} w-28`}
      type="number"
      step={step}
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      value={(p[key] as number) ?? ''}
      onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<LlmCallParams>)}
    />
  );
  const effortRow = row(
    'reasoningEffort',
    t('param.effort'),
    <select className={input} value={p.reasoningEffort ?? 'medium'} onChange={(e) => set({ reasoningEffort: e.target.value as LlmReasoningEffort })}>
      {EFFORTS.map((v) => <option key={v} value={v}>{v}</option>)}
    </select>,
    'medium',
    t('param.effortTitle'),
  );
  return (
    <div className="space-y-2">
      {/* 常用参数：凸显（accent 淡框），第一时间看到改——流式 / 思考强度 / 输出长度（#13）。 */}
      <div className="rounded-lg p-2 space-y-1.5" style={{ border: '1px solid color-mix(in oklab, var(--accent) 40%, transparent)', background: 'color-mix(in oklab, var(--accent) 7%, transparent)' }}>
        <div className="text-[11px] font-semibold text-(--accent)">{t('params.common')}</div>
        {row('stream', t('param.stream'), <span className={lbl}>{t('param.streamOn')}</span>, true, t('param.streamTitle'))}
        {effortRow}
        {row('maxOutputTokens', t('param.maxOut'), num('maxOutputTokens', 256, 1), 4096, t('param.maxOutTitle'))}
      </div>
      {/* 其余参数：折叠减噪。 */}
      <details>
        <summary className={`${lbl} cursor-pointer`}>{t('params.advanced')}</summary>
        <div className="mt-1.5 space-y-1.5">
          {row('timeoutMs', t('param.timeout'), num('timeoutMs', 1000, 1000), 120000)}
          {row('maxRetries', t('param.retries'), num('maxRetries', 1, 0, 5), 2, t('param.retriesTitle'))}
          {row('temperature', t('param.temp'), num('temperature', 0.1, 0, 2), 1)}
          {row('topP', 'Top-P', num('topP', 0.05, 0, 1), 1)}
          {row('strictTools', t('param.strict'), <span className={lbl}>{t('param.strictOn')}</span>, true)}
        </div>
      </details>
    </div>
  );
}

/** 拉取模型结果弹窗：服务方列表可能很长，逐个勾选要加入的；已在列表的标灰不可重复加入。 */
function ModelPickModal({ title, fetched, existing, onConfirm, onClose, t }: {
  title: string;
  fetched: string[];
  existing: Set<string>;
  onConfirm: (ids: string[]) => void;
  onClose: () => void;
  t: TFn;
}) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const list = fetched.filter((id) => !q || id.toLowerCase().includes(q.toLowerCase()));
  const selectable = list.filter((id) => !existing.has(id));
  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onClick={onClose}>
      <div className="w-120 max-h-[80vh] bg-(--surface) border border-(--border) rounded-xl p-4 flex flex-col gap-2" onClick={(e) => e.stopPropagation()}>
        <div className="font-semibold text-sm">{title}</div>
        <div className="flex items-center gap-2">
          <input className={`${input} flex-1`} autoFocus placeholder={t('pick.searchPlaceholder')} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className={btn} onClick={() => setSel((s) => new Set([...s, ...selectable]))}>{t('pick.selectAll')}</button>
          <button className={btn} onClick={() => setSel(new Set())}>{t('pick.clear')}</button>
        </div>
        <div className="overflow-y-auto space-y-0.5 min-h-24">
          {list.map((id) =>
            existing.has(id) ? (
              <div key={id} className="flex items-center gap-2 px-2 py-1 text-xs font-mono text-(--text-dim) opacity-60">
                <i className="ri-check-line" /> {id}
                <span className="ml-auto text-[10px]">{t('pick.inList')}</span>
              </div>
            ) : (
              <Checkbox key={id} className="px-2 py-1" checked={sel.has(id)} onChange={() => toggle(id)}>
                <span className="text-xs font-mono">{id}</span>
              </Checkbox>
            ),
          )}
          {!list.length && <div className="text-(--text-dim) text-xs p-2">{t('pick.noMatch')}</div>}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-(--text-dim) mr-auto">{t('pick.summary', { total: fetched.length, sel: sel.size })}</span>
          <button className={btn} onClick={onClose}>{t('common.cancel')}</button>
          <button className={btnPrimary} disabled={sel.size === 0} onClick={() => onConfirm([...sel])}>{t('pick.addSelected')}</button>
        </div>
      </div>
    </div>
  );
}

/** 自定义请求头编辑（走网关/中转时附带的额外请求头）。行列表是本地草稿，往上提交时才过滤空键。 */
function HeadersEditor({ value, onChange, t }: { value: Record<string, string> | undefined; onChange: (h: Record<string, string> | undefined) => void; t: TFn }) {
  const [rows, setRows] = useState<Array<[string, string]>>(() => Object.entries(value ?? {}));
  const apply = (list: Array<[string, string]>) => {
    setRows(list);
    const obj = Object.fromEntries(list.filter(([k]) => k.trim()));
    onChange(Object.keys(obj).length ? obj : undefined);
  };
  return (
    <div className="space-y-1">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input className={`${input} w-40`} value={k} placeholder={t('headers.name')} onChange={(e) => apply(rows.map((kv, j) => (j === i ? [e.target.value, kv[1]] : kv)))} />
          <input className={`${input} flex-1`} value={v} placeholder={t('headers.value')} onChange={(e) => apply(rows.map((kv, j) => (j === i ? [kv[0], e.target.value] : kv)))} />
          <button className="text-(--accent-2) text-xs cursor-pointer" onClick={() => apply(rows.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className={btn} onClick={() => apply([...rows, ['', '']])}>{t('headers.add')}</button>
    </div>
  );
}

export function LlmConfigPanel({ api, activeWorld, locale }: { api: LlmConfigApi; activeWorld: { id: string; name: string } | null; locale: Locale }) {
  const t = useMemo(() => makeT(M, locale), [locale]);
  const worldId = activeWorld?.id ?? '';
  const worldName = activeWorld?.name ?? '';
  const [cfg, setCfg] = useState<LlmConfig | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [openModels, setOpenModels] = useState<Set<string>>(new Set());
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pickModels, setPickModels] = useState<{ providerId: string; fetched: string[] } | null>(null);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [scope, setScope] = useState<'global' | 'world'>('global');
  const [visionScope, setVisionScope] = useState<'global' | 'world'>('global');
  const [policy, setPolicy] = useState<LlmWorldPolicy | null>(null);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [policyMsg, setPolicyMsg] = useState<string | null>(null);
  const [priceTable, setPriceTable] = useState<LlmPriceTable | null>(null);

  useEffect(() => {
    void api
      .getConfig()
      .then((c: Partial<LlmConfig>) => {
        const loaded: LlmConfig = {
          providers: c.providers ?? [], highModel: c.highModel ?? '', lowModel: c.lowModel ?? '',
          roles: c.roles ?? {}, media: c.media ?? {},
          ...(typeof c.usdToCny === 'number' ? { usdToCny: c.usdToCny } : {}),
        };
        setCfg(loaded);
        setSelectedId(loaded.providers[0]?.id ?? null);
      })
      .catch((e) => {
        setCfg({ providers: [], highModel: '', lowModel: '', roles: {}, media: {} });
        setNotice({ kind: 'error', text: t('notice.loadFail', { e: String(e) }) });
      });
    void api.getPrices().then((tbl) => setPriceTable(tbl?.entries?.length ? tbl : null)).catch(() => {});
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

  const provider = useMemo(() => cfg?.providers.find((p) => p.id === selectedId) ?? null, [cfg, selectedId]);

  if (!cfg) return <div className="p-3 text-sm text-(--text-dim)">{t('loading')}</div>;

  const mutate = (fn: (c: LlmConfig) => LlmConfig) => {
    setCfg((c) => (c ? fn(c) : c));
    setDirty(true);
  };
  const cleanMerge = <T extends object>(obj: T, patch: { [K in keyof T]?: T[K] | undefined }): T => {
    const out = { ...obj, ...patch } as Record<string, unknown>;
    for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete out[k];
    return out as T;
  };
  const setProvider = (id: string, patch: { [K in keyof Provider]?: Provider[K] | undefined }) =>
    mutate((c) => ({ ...c, providers: c.providers.map((p) => (p.id === id ? cleanMerge(p, patch) : p)) }));
  const setModel = (pid: string, idx: number, patch: { [K in keyof LlmModelEntry]?: LlmModelEntry[K] | undefined }) =>
    mutate((c) => ({
      ...c,
      providers: c.providers.map((p) => (p.id === pid ? { ...p, models: p.models.map((m, i) => (i === idx ? cleanMerge(m, patch) : m)) } : p)),
    }));

  const addProvider = () => {
    const id = newId();
    mutate((c) => ({ ...c, providers: [...c.providers, { id, name: t('provider.new'), dialect: 'openai', baseUrl: '', apiKey: '', models: [] }] }));
    setSelectedId(id);
    setTestResult(null);
  };
  const removeProvider = (id: string) => {
    mutate((c) => ({ ...c, providers: c.providers.filter((p) => p.id !== id) }));
    if (selectedId === id) setSelectedId(null);
  };

  const fetchModels = async (p: Provider) => {
    setNotice(null);
    try {
      const data = await api.fetchModels(p);
      if (data.error || !data.models?.length) {
        setNotice({ kind: 'error', text: t('fetch.fail', { name: p.name, reason: data.error ?? t('fetch.empty') }) });
        return;
      }
      setPickModels({ providerId: p.id, fetched: data.models });
    } catch (e) {
      setNotice({ kind: 'error', text: t('fetch.failGeneric', { e: String(e) }) });
    }
  };

  const testConnection = async (p: Provider) => {
    setTesting(true);
    setTestResult(null);
    try {
      const data = await api.testConnection({ provider: p, model: p.models[0]?.id ?? '' });
      setTestResult(
        data.ok
          ? { ok: true, text: t('test.ok', { model: data.model ?? '', ms: data.latencyMs ?? 0 }) }
          : { ok: false, text: t('test.fail', { e: data.error ?? t('test.unknownErr') }) },
      );
    } catch (e) {
      setTestResult({ ok: false, text: t('test.fail', { e: String(e) }) });
    } finally {
      setTesting(false);
    }
  };

  const onSave = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await api.saveConfig({
        providers: cfg.providers, highModel: cfg.highModel, lowModel: cfg.lowModel, roles: cfg.roles ?? {}, media: cfg.media ?? {},
        ...(cfg.usdToCny !== undefined ? { usdToCny: cfg.usdToCny } : {}),
      });
      setDirty(false);
      setNotice({ kind: 'ok', text: t('notice.saved') });
    } catch (e) {
      setNotice({ kind: 'error', text: t('notice.saveFail', { e: String(e) }) });
    } finally {
      setBusy(false);
    }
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
  const toggleModelOpen = (key: string) =>
    setOpenModels((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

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
        <span className="whitespace-nowrap"><i className="ri-key-2-line" /> {t('title')}</span>
        {(dirty || policyDirty) && <span className="text-(--accent-2) text-[11px] whitespace-nowrap">{t('unsaved')}</span>}
        <span className={`${lbl} ml-auto whitespace-nowrap`}>{t('usdRate')}</span>
        <input
          className={`${input} w-14 tabular-nums`}
          value={cfg.usdToCny ?? ''}
          placeholder={String(DEFAULT_USD_TO_CNY)}
          title={t('usdRate.title')}
          onChange={(e) => {
            const raw = e.target.value.trim();
            const n = Number(raw);
            mutate((c) => {
              const next = { ...c };
              if (raw && Number.isFinite(n) && n > 0) next.usdToCny = n;
              else delete next.usdToCny;
              return next;
            });
          }}
        />
        <span className={`${lbl} whitespace-nowrap`}>{t('saveHintTop')}</span>
      </div>

      {notice && (
        <div className="mx-3 mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs" style={{ borderColor: notice.kind === 'error' ? 'var(--accent-2)' : 'var(--good)', color: notice.kind === 'error' ? 'var(--accent-2)' : 'var(--good)' }}>
          <span className="flex-1">{notice.text}</span>
          <button className="cursor-pointer opacity-70 hover:opacity-100" onClick={() => setNotice(null)}>✕</button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <div className="w-44 shrink-0 border-r border-(--border) flex flex-col">
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {cfg.providers.map((p) => (
              <button
                key={p.id}
                className={`w-full text-left px-2 py-1.5 rounded text-xs cursor-pointer border ${selectedId === p.id ? 'border-(--accent) bg-(--card)' : 'border-transparent hover:bg-(--card)'}`}
                onClick={() => { setSelectedId(p.id); setTestResult(null); setShowKey(false); }}
              >
                <div className="truncate">{p.name || t('unnamed')}</div>
                <div className={`${lbl} truncate`}>{t(DIALECTS.find((d) => d.value === p.dialect)?.labelKey ?? '') || p.dialect} · {t('modelsSuffix', { n: p.models.length })}</div>
              </button>
            ))}
            {!cfg.providers.length && <div className={`${lbl} p-2`}>{t('noProviders')}</div>}
          </div>
          <div className="p-2 border-t border-(--border)">
            <button className={`${btn} w-full`} onClick={addProvider}>{t('addProvider')}</button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {provider && (
            <div className="rounded-lg border border-(--border) bg-(--surface) p-2.5 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input className={`${input} flex-1 min-w-28`} value={provider.name} placeholder={t('displayName')} onChange={(e) => setProvider(provider.id, { name: e.target.value })} />
                <span className={`${lbl} shrink-0 whitespace-nowrap`}>{t('apiProtocol')}</span>
                <select className={input} value={provider.dialect} onChange={(e) => setProvider(provider.id, { dialect: e.target.value as LlmDialect })}>
                  {DIALECTS.map((d) => <option key={d.value} value={d.value}>{t(d.labelKey)}</option>)}
                </select>
                <button className="text-(--accent-2) text-xs cursor-pointer whitespace-nowrap shrink-0" title={t('deleteProvider.title')} onClick={() => removeProvider(provider.id)}>{t('deleteProvider')}</button>
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>Base URL</span>
                <input className={`${input} flex-1`} value={provider.baseUrl} placeholder={t('baseUrlEmpty')} onChange={(e) => setProvider(provider.id, { baseUrl: e.target.value })} />
              </div>
              <div className="flex items-center gap-2">
                <span className={`${lbl} w-16 shrink-0`}>API Key</span>
                <input className={`${input} flex-1`} type={showKey ? 'text' : 'password'} value={provider.apiKey} placeholder="sk-…" title={t('apiKey.title')} onChange={(e) => setProvider(provider.id, { apiKey: e.target.value })} />
                <button className={btn} onClick={() => setShowKey((v) => !v)}>{showKey ? t('hide') : t('show')}</button>
              </div>

              <details open={!!provider.budget}>
                <summary className={`${lbl} cursor-pointer`}>
                  {t('budget.summary')}{provider.budget ? t('budget.set', { d: provider.budget.dailyCost ?? t('unlimited'), t: provider.budget.totalCost ?? t('unlimited') }) : t('budget.unset')}
                </summary>
                <div className="mt-1.5 rounded-lg bg-(--card) border border-(--border) p-2 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap`}>{t('budget.dailyLimit')}</span>
                    <input
                      className={`${input} w-24 tabular-nums`}
                      value={provider.budget?.dailyCost ?? ''}
                      placeholder={t('unlimited')}
                      title={t('budget.dailyTitle')}
                      onChange={(e) => {
                        const n = Number(e.target.value.trim());
                        const b: LlmProviderBudget = {};
                        if (e.target.value.trim() && Number.isFinite(n) && n > 0) b.dailyCost = n;
                        if (provider.budget?.totalCost !== undefined) b.totalCost = provider.budget.totalCost;
                        if (provider.budget?.sinceMs !== undefined) b.sinceMs = provider.budget.sinceMs;
                        setProvider(provider.id, { budget: b.dailyCost !== undefined || b.totalCost !== undefined ? b : undefined });
                      }}
                    />
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap text-right`}>{t('budget.totalLimit')}</span>
                    <input
                      className={`${input} w-24 tabular-nums`}
                      value={provider.budget?.totalCost ?? ''}
                      placeholder={t('unlimited')}
                      title={t('budget.totalTitle')}
                      onChange={(e) => {
                        const n = Number(e.target.value.trim());
                        const b: LlmProviderBudget = {};
                        if (provider.budget?.dailyCost !== undefined) b.dailyCost = provider.budget.dailyCost;
                        if (e.target.value.trim() && Number.isFinite(n) && n > 0) b.totalCost = n;
                        if (provider.budget?.sinceMs !== undefined) b.sinceMs = provider.budget.sinceMs;
                        setProvider(provider.id, { budget: b.dailyCost !== undefined || b.totalCost !== undefined ? b : undefined });
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${lbl} w-24 shrink-0 whitespace-nowrap`}>{t('budget.sinceLabel')}</span>
                    <span className={lbl}>{provider.budget?.sinceMs ? new Date(provider.budget.sinceMs).toLocaleString() : t('budget.allHistory')}</span>
                    <button className={btn} disabled={provider.budget?.totalCost === undefined} title={t('budget.resetTitle')} onClick={() => setProvider(provider.id, { budget: { ...(provider.budget ?? {}), sinceMs: Date.now() } })}>
                      {t('budget.reset')}
                    </button>
                    <span className={lbl}>{t('budget.note')}</span>
                  </div>
                </div>
              </details>

              <details>
                <summary className={`${lbl} cursor-pointer`}>{t('headers.summary')}{provider.headers && Object.keys(provider.headers).length ? t('headers.count', { n: Object.keys(provider.headers).length }) : ''}</summary>
                <div className="mt-1.5 rounded-lg bg-(--card) border border-(--border) p-2">
                  <HeadersEditor key={provider.id} value={provider.headers} onChange={(h) => setProvider(provider.id, { headers: h })} t={t} />
                </div>
              </details>

              {/* 供应商默认参数：直接铺开（不折叠），常用参数第一时间可见可改（#13）。 */}
              <div>
                <div className={`${lbl} mb-1.5`}>{t('defaults.summary')}</div>
                <div className="rounded-lg bg-(--card) border border-(--border) p-2">
                  <ParamsEditor value={provider.defaults} onChange={(d) => setProvider(provider.id, { defaults: d })} t={t} />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`${lbl} whitespace-nowrap`}>{t('models.label', { n: provider.models.length })}</span>
                  <button className={`${btn} whitespace-nowrap shrink-0`} onClick={() => void fetchModels(provider)}>{t('models.fetch')}</button>
                  <button className={`${btn} whitespace-nowrap shrink-0`} onClick={() => setProvider(provider.id, { models: [...provider.models, { id: '' }] })}>{t('models.manualAdd')}</button>
                  <span className="ml-auto" />
                  <button className={`${btn} whitespace-nowrap shrink-0`} disabled={testing} onClick={() => void testConnection(provider)}>
                    {testing ? t('models.testing') : t('models.test')}
                  </button>
                </div>
                {testResult && <div className="text-xs" style={{ color: testResult.ok ? 'var(--good)' : 'var(--accent-2)' }}>{testResult.text}</div>}
                {provider.models.map((m, i) => {
                  const key = `${provider.id}:${i}`;
                  const open = openModels.has(key);
                  const paramCount = m.params ? Object.keys(m.params).length : 0;
                  const builtin = lookupPriceTable(priceTable, m.id);
                  const cur = m.pricing?.currency === 'USD' ? '$' : '¥';
                  const hasAuthorPrice = m.pricing !== undefined;
                  const priceState = hasAuthorPrice
                    ? { text: `${cur}${m.pricing!.inputPerM ?? 0}/${cur}${m.pricing!.outputPerM ?? 0}`, color: 'var(--good)' }
                    : builtin
                      ? { text: `${t('price.officialPrefix')} ${builtin.currency === 'USD' ? '$' : '¥'}${builtin.inputPerM}/${builtin.outputPerM}`, color: 'var(--text-dim)' }
                      : { text: t('price.unpriced'), color: 'var(--accent-2)' };
                  const setPricing = (patch: { inputPerM?: number | undefined; outputPerM?: number | undefined; currency?: 'CNY' | 'USD' }): void => {
                    const merged = { ...(m.pricing ?? {}), ...patch };
                    const p: LlmPricing = {};
                    if (typeof merged.inputPerM === 'number') p.inputPerM = merged.inputPerM;
                    if (typeof merged.outputPerM === 'number') p.outputPerM = merged.outputPerM;
                    if (merged.currency === 'USD' || merged.currency === 'CNY') p.currency = merged.currency;
                    setModel(provider.id, i, { pricing: p.inputPerM !== undefined || p.outputPerM !== undefined ? p : undefined });
                  };
                  return (
                    <div key={key} className="rounded border border-(--border) px-2 py-1.5 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input className={`${input} flex-1 min-w-32 font-mono`} value={m.id} placeholder={t('model.idPlaceholder')} onChange={(e) => setModel(provider.id, i, { id: e.target.value })} />
                        <input className={`${input} w-28 shrink-0`} value={m.label ?? ''} placeholder={t('displayName')} onChange={(e) => setModel(provider.id, i, { label: e.target.value || undefined })} />
                        <span className="text-[10px] whitespace-nowrap tabular-nums" style={{ color: priceState.color }} title={t('model.priceTitle')}>{priceState.text}</span>
                        <Checkbox checked={m.vision === true} title={t('model.visionTitle')} onChange={(on) => setModel(provider.id, i, { vision: on || undefined })}>
                          <span className={`${lbl} whitespace-nowrap`}>{t('model.canVision')}</span>
                        </Checkbox>
                        <button className={`${btn} w-24 inline-flex items-center justify-center gap-1`} onClick={() => toggleModelOpen(key)} title={t('model.paramsTitle')}>
                          <i className={open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'} />
                          {t('model.params')}
                          {paramCount > 0 && <span className="text-[10px] text-(--accent)">{paramCount}</span>}
                        </button>
                        <button className="text-(--accent-2) text-xs cursor-pointer" onClick={() => setProvider(provider.id, { models: provider.models.filter((_, j) => j !== i) })}>✕</button>
                      </div>
                      {open && (
                        <div className="rounded-lg bg-(--card) border border-(--border) p-2 space-y-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`${lbl} shrink-0`}>{t('price.perM')}</span>
                            <span className={lbl}>{t('price.input')}</span>
                            <input className={`${input} w-20 tabular-nums`} value={m.pricing?.inputPerM ?? ''} placeholder={builtin ? String(builtin.inputPerM) : '—'} onChange={(e) => { const n = Number(e.target.value.trim()); setPricing({ inputPerM: e.target.value.trim() && Number.isFinite(n) && n >= 0 ? n : undefined }); }} />
                            <span className={lbl}>{t('price.output')}</span>
                            <input className={`${input} w-20 tabular-nums`} value={m.pricing?.outputPerM ?? ''} placeholder={builtin ? String(builtin.outputPerM) : '—'} onChange={(e) => { const n = Number(e.target.value.trim()); setPricing({ outputPerM: e.target.value.trim() && Number.isFinite(n) && n >= 0 ? n : undefined }); }} />
                            <select className={input} value={m.pricing?.currency ?? 'CNY'} onChange={(e) => setPricing({ currency: e.target.value === 'USD' ? 'USD' : 'CNY' })} title={t('currency.title')}>
                              <option value="CNY">{t('currency.cny')}</option>
                              <option value="USD">{t('currency.usd')}</option>
                            </select>
                            {builtin && !hasAuthorPrice && (
                              <button className={btn} title={t('price.adoptTitle', { c: builtin.currency === 'USD' ? '$' : '¥', i: builtin.inputPerM, o: builtin.outputPerM, asOf: priceTable?.asOf ?? '' })} onClick={() => setModel(provider.id, i, { pricing: { inputPerM: builtin.inputPerM, outputPerM: builtin.outputPerM, currency: builtin.currency } })}>
                                {t('price.adopt')}
                              </button>
                            )}
                            {!builtin && !hasAuthorPrice && <span className="text-[10px] text-(--accent-2)">{t('price.unpricedNote')}</span>}
                          </div>
                          <ParamsEditor value={m.params} onChange={(pp) => setModel(provider.id, i, { params: pp })} t={t} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!provider && <div className={lbl}>{t('provider.pickHint')}</div>}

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
      </div>

      <div className="flex items-center gap-3 px-3 py-2 border-t border-(--border)">
        <button className={btnPrimary} disabled={busy || !dirty} onClick={() => void onSave()}>
          {busy ? t('save.saving') : dirty ? t('save.global') : t('save.saved')}
        </button>
        <span className={lbl}>{t('save.hint')}</span>
      </div>

      {pickModels && (() => {
        const p = cfg.providers.find((x) => x.id === pickModels.providerId);
        if (!p) return null;
        return (
          <ModelPickModal
            title={t('pick.title', { name: p.name, n: pickModels.fetched.length })}
            fetched={pickModels.fetched}
            existing={new Set(p.models.map((m) => m.id))}
            onConfirm={(ids) => {
              setProvider(p.id, { models: [...p.models, ...ids.map((id): LlmModelEntry => ({ id }))] });
              setPickModels(null);
              setNotice({ kind: 'ok', text: t('pick.added', { n: ids.length }) });
            }}
            onClose={() => setPickModels(null)}
            t={t}
          />
        );
      })()}
    </div>
  );
}
