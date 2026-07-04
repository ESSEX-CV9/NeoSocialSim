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
export type LlmRoleId = 'ca' | 'rp' | 'status' | 'life' | 'vision' | 'batch';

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
    return {
      id: String(o.id ?? ''),
      ...(typeof o.label === 'string' && o.label ? { label: o.label } : {}),
      ...(o.vision === true ? { vision: true } : {}),
      ...(o.params && typeof o.params === 'object' ? { params: o.params as LlmCallParams } : {}),
    };
  }).filter((m) => m.id);
  return {
    id: String(p.id ?? ''),
    name: String(p.name ?? ''),
    dialect,
    baseUrl,
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    ...(p.headers && typeof p.headers === 'object' ? { headers: p.headers as Record<string, string> } : {}),
    ...(p.defaults && typeof p.defaults === 'object' ? { defaults: p.defaults as LlmCallParams } : {}),
    models,
  };
}

/** 合并参数：模型级覆盖供应商级（逐字段）。 */
export function mergeCallParams(providerDefaults?: LlmCallParams, modelParams?: LlmCallParams): LlmCallParams {
  return { ...(providerDefaults ?? {}), ...(modelParams ?? {}) };
}
