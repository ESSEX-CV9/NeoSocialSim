/**
 * LLM 配置文件契约（`data/llm-config.json`，实例级、不入 git）。设计见 docs/llm-layer/m5-llm-provider-config.md。
 * 三方共用：server admin 读写（编辑器 LLM 配置面板经其代理）、simulator 直读消费。
 * 三层结构：供应商 → 模型 → 参数。旧 v1 格式（models 为字符串数组、source 四值）经 normalizeLlmConfig
 * 在读入口一次性规范化——规范化只有这一处，server 与 simulator 共用，不各写兼容分支。
 *
 * 「调用环节（role）」：模拟器里每一类要调大模型的工作。每个环节可各自指定用哪档模型，
 * 或直指某提供商的某个具体模型——作者由此把贵模型花在刀刃上。
 */

/** 调用环节 id。将来 GM 调度等环节加入即在此扩展。 */
export type LlmRoleId = 'ca' | 'rp' | 'status' | 'life' | 'vision' | 'batch' | 'story';

export interface LlmRoleMeta {
  id: LlmRoleId;
  /** 面板显示名（大白话）。 */
  name: string;
  /** 这一环节是干嘛的（面板说明用）。 */
  description: string;
  /** 配置未指定该环节时用的档位。 */
  defaultChoice: 'high' | 'low';
}

/** 全部调用环节及其默认档。回写是高频小判断按成本分层默认低档；备料/内容生成/生活线推演默认高档（推演是全系统连续性的源头）。 */
export const LLM_ROLES: LlmRoleMeta[] = [
  { id: 'ca', name: '备料', description: '生成内容前帮写手找资料：读时间线等上下文，整理成材料', defaultChoice: 'high' },
  { id: 'rp', name: '内容生成', description: '扮演角色写出帖子/回复（提示词预览的「真跑一次」也走这一环节）', defaultChoice: 'high' },
  { id: 'status', name: '状态回写', description: '判断发生的事对角色心理的影响，产出参数调整', defaultChoice: 'low' },
  { id: 'life', name: '生活线推演', description: '按模拟时间推进角色的线下生活叙事，并排当天的发帖意向', defaultChoice: 'high' },
  { id: 'vision', name: '图片描述', description: '给不能看图的模型描述候选图、给入库媒体沉淀替代文字（须选带「能看图」标记的模型）', defaultChoice: 'low' },
  { id: 'batch', name: '批量生成', description: '按话题批量预写库存内容（氛围帖/回复与打包讨论串），一次调用产多条、走低优先级队列', defaultChoice: 'low' },
  { id: 'story', name: '剧情推演', description: '读世界近况编排世界事件：写旁白、建与调度一时话题（编辑器手动触发，是世界剧情连续性的源头）', defaultChoice: 'high' },
];

/**
 * 渠道类型（API 协议）：决定请求怎么发的是协议不是厂牌。
 * openai = chat-completions 兼容协议（DeepSeek 与各类兼容网关都走它）；
 * openai-responses = OpenAI 新版 Responses API（/v1/responses，与 chat-completions 并存、二选一按服务方支持）。
 */
export type LlmDialect = 'openai' | 'openai-responses' | 'anthropic' | 'google';

export type LlmReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

/**
 * 调用参数集。每一项"未设置 = 不发该参数、用服务方默认"。
 * 生效顺序（后者只是前者的缺省）：调用方业务参数 > 模型级 params > 供应商级 defaults > 引擎内置缺省。
 */
export interface LlmCallParams {
  /** 流式输出（provider 聚合为完整响应；价值是长产出不被网关掐断）。 */
  stream?: boolean;
  /** 单次调用超时（毫秒）。 */
  timeoutMs?: number;
  /** 自动重试次数（仅 429/5xx/网络错误，指数退避；缺省 0 不重试）。 */
  maxRetries?: number;
  temperature?: number;
  topP?: number;
  /** 输出上限缺省。调用环节传入的业务上限优先，此值不得放大它。 */
  maxOutputTokens?: number;
  /** 思考强度（支持推理的模型才生效；不支持的协议/模型忽略）。 */
  reasoningEffort?: LlmReasoningEffort;
  /** 严格工具模式：API 端强制工具入参符合 schema（openai/anthropic 支持；google 忽略）。 */
  strictTools?: boolean;
}

/** 模型价格（每百万 token）。作者填的优先于内置资费表；都没有 = 该模型"未定价"，用量只显示 token 不显示钱。 */
export interface LlmPricing {
  /** 输入价（每百万 token）。 */
  inputPerM?: number;
  /** 输出价（每百万 token）。 */
  outputPerM?: number;
  /** 计价币种；缺省 CNY。 */
  currency?: 'CNY' | 'USD';
}

/** 供应商预算（每日 + 总额双层，任一超限该家在解析层等同"没填 key"；金额为估算口径的元）。 */
export interface LlmProviderBudget {
  /** 每日上限（元）；不设 = 不限。按真实本地自然日，过 0 点自动恢复。 */
  dailyCost?: number;
  /** 总额上限（元，自 sinceMs 起累计）；不设 = 不限。 */
  totalCost?: number;
  /** 总额累计起点（真实 unix 毫秒；面板「重置累计」写入当前时刻）。缺省 = 全部历史。 */
  sinceMs?: number;
}

/** 模型条目（从裸字符串升级）。 */
export interface LlmModelEntry {
  /** API 模型 id。 */
  id: string;
  /** 显示名（可空）。 */
  label?: string;
  /** 能力标记：能看图。作者勾选，系统不猜。 */
  vision?: boolean;
  /** 模型级参数覆盖（盖过供应商级 defaults）。 */
  params?: LlmCallParams;
  /** 作者填的价格（优先于内置资费表；走网关/代理商时按实际价填）。 */
  pricing?: LlmPricing;
}

export interface LlmProviderEntry {
  id: string;
  name: string;
  /** 渠道类型（API 协议）。 */
  dialect: LlmDialect;
  baseUrl: string;
  apiKey: string;
  /** 自定义请求头（走网关/反代的鉴权与路由头）。 */
  headers?: Record<string, string>;
  /** 供应商级默认参数（该供应商全部模型的缺省）。 */
  defaults?: LlmCallParams;
  /** 这一家的预算（钱花在这家的 key 上，超限只停这家，解析回退接住）。 */
  budget?: LlmProviderBudget;
  models: LlmModelEntry[];
}

/** 看图能力两开关（作者显式开启，默认都关）。消费方为选图链路（设计 m5-context-assembly §6.4）。 */
export interface LlmMediaSwitches {
  /** 选图前生成图片描述：用 vision 环节给候选图产文字描述，供不能看图的写手选图。 */
  captionEnabled?: boolean;
  /** 直接看图：写手模型带 vision 标记时，媒体工具结果直接携带候选图。 */
  directVision?: boolean;
}

/**
 * `data/llm-config.json` 的完整形态（v2）。`highModel` / `lowModel` 为 `'提供商id|模型id'` 引用；
 * `roles` 每项取值 `'high'` / `'low'`（用全局档位）或 `'提供商id|模型id'`（直指具体模型），
 * 缺省环节用 `LLM_ROLES` 的 defaultChoice。
 */
export interface LlmConfigFile {
  providers: LlmProviderEntry[];
  highModel: string;
  lowModel: string;
  roles?: Partial<Record<LlmRoleId, string>>;
  media?: LlmMediaSwitches;
  /** 美元→元汇率（美元计价的模型折算显示与预算判断用）；缺省 7.2。 */
  usdToCny?: number;
}

/**
 * 世界级策略覆盖（`data/worlds/<id>/llm-policy.json`，设计 m5-llm-provider-config §1.5）：
 * 只含要覆盖的项，逐项生效顺序 世界 policy > 实例 llm-config > 内置默认。
 * 供应商/密钥/模型列表不进 policy——策略随世界，装机资产全局共享。
 */
export interface LlmWorldPolicy {
  highModel?: string;
  lowModel?: string;
  roles?: Partial<Record<LlmRoleId, string>>;
  media?: LlmMediaSwitches;
}

/**
 * openai 兼容协议的 base 归一化：容忍作者填「带/不带 /v1」「带/不带尾斜杠」，
 * 统一产出「含 /v1、无尾斜杠」的规范 base——openai SDK（运行时真跑）与 /models、/chat/completions、
 * /responses 端点（拉模型、测试连接）三处按此拼，口径一致。传空返回 undefined，交由各处回落各自官方默认。
 * 仅 openai 家（openai / openai-responses / deepseek）适用；anthropic / google 的 base 约定不同，别套用。
 */
export function normalizeOpenAIBaseUrl(baseUrl?: string): string | undefined {
  const s = (baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!s) return undefined;
  return /\/v1$/i.test(s) ? s : `${s}/v1`;
}

/** 规范化世界策略文件（simulator 直读与编辑器后端读写共用，单点唯一）。 */
export function normalizeLlmPolicy(raw: unknown): LlmWorldPolicy {
  const r = (raw ?? {}) as Record<string, unknown>;
  const media = (r.media && typeof r.media === 'object' ? r.media : {}) as Record<string, unknown>;
  return {
    ...(typeof r.highModel === 'string' && r.highModel ? { highModel: r.highModel } : {}),
    ...(typeof r.lowModel === 'string' && r.lowModel ? { lowModel: r.lowModel } : {}),
    ...(r.roles && typeof r.roles === 'object' && Object.keys(r.roles).length
      ? { roles: r.roles as Partial<Record<LlmRoleId, string>> }
      : {}),
    ...(typeof media.captionEnabled === 'boolean' || typeof media.directVision === 'boolean'
      ? {
          media: {
            ...(typeof media.captionEnabled === 'boolean' ? { captionEnabled: media.captionEnabled } : {}),
            ...(typeof media.directVision === 'boolean' ? { directVision: media.directVision } : {}),
          },
        }
      : {}),
  };
}

/** 规范化任意来路的配置（含旧 v1：models 字符串数组、source 四值）为 v2。读入口调用，单点唯一。 */
export function normalizeLlmConfig(raw: unknown): LlmConfigFile {
  const r = (raw ?? {}) as Record<string, unknown>;
  const providers = Array.isArray(r.providers) ? r.providers : [];
  return {
    providers: providers.map((p) => normalizeProvider(p as Record<string, unknown>)),
    highModel: typeof r.highModel === 'string' ? r.highModel : '',
    lowModel: typeof r.lowModel === 'string' ? r.lowModel : '',
    ...(r.roles && typeof r.roles === 'object' ? { roles: r.roles as Partial<Record<LlmRoleId, string>> } : {}),
    ...(r.media && typeof r.media === 'object' ? { media: r.media as LlmMediaSwitches } : {}),
    ...(typeof r.usdToCny === 'number' && r.usdToCny > 0 ? { usdToCny: r.usdToCny } : {}),
  };
}

/** 规范化价格字段（作者填的模型价）；无有效数字返回 undefined。 */
function normalizePricing(raw: unknown): LlmPricing | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  const inputPerM = typeof p.inputPerM === 'number' && p.inputPerM >= 0 ? p.inputPerM : undefined;
  const outputPerM = typeof p.outputPerM === 'number' && p.outputPerM >= 0 ? p.outputPerM : undefined;
  if (inputPerM === undefined && outputPerM === undefined) return undefined;
  return {
    ...(inputPerM !== undefined ? { inputPerM } : {}),
    ...(outputPerM !== undefined ? { outputPerM } : {}),
    ...(p.currency === 'USD' ? { currency: 'USD' as const } : p.currency === 'CNY' ? { currency: 'CNY' as const } : {}),
  };
}

/** 规范化供应商预算；无任一上限返回 undefined（sinceMs 单独存在没有意义）。 */
function normalizeBudget(raw: unknown): LlmProviderBudget | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const b = raw as Record<string, unknown>;
  const dailyCost = typeof b.dailyCost === 'number' && b.dailyCost > 0 ? b.dailyCost : undefined;
  const totalCost = typeof b.totalCost === 'number' && b.totalCost > 0 ? b.totalCost : undefined;
  if (dailyCost === undefined && totalCost === undefined) return undefined;
  return {
    ...(dailyCost !== undefined ? { dailyCost } : {}),
    ...(totalCost !== undefined ? { totalCost } : {}),
    ...(typeof b.sinceMs === 'number' && b.sinceMs > 0 ? { sinceMs: b.sinceMs } : {}),
  };
}

function normalizeProvider(p: Record<string, unknown>): LlmProviderEntry {
  // v1 的 source（anthropic|google|openai|deepseek）→ 协议：deepseek 是 OpenAI 兼容协议。
  const rawDialect = (p.dialect ?? p.source ?? 'openai') as string;
  const dialect: LlmDialect =
    rawDialect === 'anthropic' ? 'anthropic'
    : rawDialect === 'google' ? 'google'
    : rawDialect === 'openai-responses' ? 'openai-responses'
    : 'openai';
  // v1 的 deepseek 来源留空 baseUrl 表示官方缺省；openai 协议的空缺省指 OpenAI 官方，迁移时落死原意
  let baseUrl = typeof p.baseUrl === 'string' ? p.baseUrl : '';
  if (!baseUrl && rawDialect === 'deepseek') baseUrl = 'https://api.deepseek.com';
  const models = (Array.isArray(p.models) ? p.models : []).map((m): LlmModelEntry => {
    if (typeof m === 'string') return { id: m };
    const o = m as Record<string, unknown>;
    const pricing = normalizePricing(o.pricing);
    return {
      id: String(o.id ?? ''),
      ...(typeof o.label === 'string' && o.label ? { label: o.label } : {}),
      ...(o.vision === true ? { vision: true } : {}),
      ...(o.params && typeof o.params === 'object' ? { params: o.params as LlmCallParams } : {}),
      ...(pricing ? { pricing } : {}),
    };
  }).filter((m) => m.id);
  const budget = normalizeBudget(p.budget);
  return {
    id: String(p.id ?? ''),
    name: String(p.name ?? ''),
    dialect,
    baseUrl,
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    ...(p.headers && typeof p.headers === 'object' ? { headers: p.headers as Record<string, string> } : {}),
    ...(p.defaults && typeof p.defaults === 'object' ? { defaults: p.defaults as LlmCallParams } : {}),
    ...(budget ? { budget } : {}),
    models,
  };
}

/** 合并参数：模型级覆盖供应商级（逐字段）。 */
export function mergeCallParams(providerDefaults?: LlmCallParams, modelParams?: LlmCallParams): LlmCallParams {
  return { ...(providerDefaults ?? {}), ...(modelParams ?? {}) };
}

// ── 资费估算（simulator 预算闸与编辑器用量面板共用同一套口径）──

/** 内置资费表条目（data/global-config/llm-prices.json）：公开牌价缺省，作者填的模型价优先。 */
export interface LlmPriceTableEntry {
  /** 模型 id 匹配：先精确后前缀（如 "claude-sonnet-4-5" 匹配 "claude-sonnet-4-5-20250929"）。 */
  match: string;
  inputPerM: number;
  outputPerM: number;
  currency: 'CNY' | 'USD';
  note?: string;
}

export interface LlmPriceTable {
  /** 牌价截至日期（价格会过时，内置表只是缺省不是权威）。 */
  asOf: string;
  entries: LlmPriceTableEntry[];
}

export const DEFAULT_USD_TO_CNY = 7.2;

/** 查内置资费表：先精确匹配，再取能前缀匹配的最长条目；无命中 null。 */
export function lookupPriceTable(table: LlmPriceTable | null | undefined, modelId: string): LlmPriceTableEntry | null {
  if (!table?.entries?.length) return null;
  const exact = table.entries.find((e) => e.match === modelId);
  if (exact) return exact;
  let best: LlmPriceTableEntry | null = null;
  for (const e of table.entries) {
    if (modelId.startsWith(e.match) && (!best || e.match.length > best.match.length)) best = e;
  }
  return best;
}

/** 某模型的有效价格：作者填的（模型条目 pricing）> 内置表 > null（未定价）。 */
export function effectivePricing(
  model: LlmModelEntry | undefined,
  modelId: string,
  table: LlmPriceTable | null | undefined,
): LlmPricing | null {
  if (model?.pricing && (model.pricing.inputPerM !== undefined || model.pricing.outputPerM !== undefined)) {
    return model.pricing;
  }
  const hit = lookupPriceTable(table, modelId);
  if (hit) return { inputPerM: hit.inputPerM, outputPerM: hit.outputPerM, currency: hit.currency };
  return null;
}

/** 按有效价格估算一笔用量的钱（统一折算成元）；未定价返回 null（不糊弄假数字）。 */
export function estimateCostCny(
  tokens: { inputTokens: number; outputTokens: number },
  pricing: LlmPricing | null,
  usdToCny: number = DEFAULT_USD_TO_CNY,
): number | null {
  if (!pricing) return null;
  const raw = (tokens.inputTokens / 1_000_000) * (pricing.inputPerM ?? 0) + (tokens.outputTokens / 1_000_000) * (pricing.outputPerM ?? 0);
  return pricing.currency === 'USD' ? raw * usdToCny : raw;
}
