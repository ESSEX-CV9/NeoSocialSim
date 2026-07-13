import { readFileSync, existsSync } from 'fs';
import { resolve as resolvePath, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_USD_TO_CNY,
  LLM_ROLES,
  effectivePricing,
  estimateCostCny,
  mergeCallParams,
  normalizeLlmConfig,
  normalizeLlmPolicy,
  type LlmCallParams,
  type LlmConfigFile,
  type LlmMediaSwitches,
  type LlmModelEntry,
  type LlmPriceTable,
  type LlmProviderEntry,
  type LlmRoleId,
  type LlmWorldPolicy,
} from '@socialsim/shared';
import type { LLMProvider } from './types.js';
import { createProvider } from './provider-factory.js';
import { localDay } from './usage-store.js';
import { logger } from '../logger.js';

/**
 * LLM 注册表（设计 docs/llm-layer/m5-llm-provider-config.md §3）：解析 data/llm-config.json（v2，
 * 旧 v1 经共享规范化单点升格），按「调用环节」解析出该用的（提供商实例, 模型）。
 *
 * 参数注入：解析出的 provider 是一层薄包裹——每次 chat 自动带上 供应商级 defaults + 模型级 params
 * 的合并结果（调用方业务参数仍优先，见 LLMProvider.chat 的 call 语义）。调用点因此不感知参数体系。
 *
 * 环节的模型选择 roles[环节] = 'high' | 'low' | '提供商id|模型id'；缺省用环节元数据的 defaultChoice。
 * 引用无效（提供商不存在/无 key/引用畸形）逐级回退：直指 → high 档 → null。
 * vision 环节额外要求命中模型带「能看图」标记，且 media.captionEnabled 开启才可解析（作者显式开关）。
 *
 * 世界级策略覆盖（设计 §1.5）：档位 / 环节 / media 开关逐项按 世界 policy > 实例配置 > 内置默认 取值；
 * 供应商与模型只有实例级。policy 随活动世界由 simulator 加载传入。
 */

const repoRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT_CONFIG_PATH = join(repoRoot, 'data', 'llm-config.json');

export interface ResolvedLlm {
  provider: LLMProvider;
  model: string;
  /** 命中模型的能力标记：能看图（直传开关的前提之一；stub 可不填=不可看图）。 */
  vision?: boolean;
}

/** 一次成功调用的用量事件（包裹层回报；记账落盘由外部 sink 负责，registry 不管存储）。 */
export interface LlmUsageEvent {
  providerId: string;
  model: string;
  role: LlmRoleId;
  inputTokens: number;
  outputTokens: number;
}

/** 账本读口（预算判断用；simulator 传 UsageStore，冒烟可传内存替身）。 */
export interface LlmUsageReader {
  tokensByModelOnDay(providerId: string, day: string): Array<{ model: string; inputTokens: number; outputTokens: number }>;
  tokensByModelSince(providerId: string, sinceMs: number): Array<{ model: string; inputTokens: number; outputTokens: number }>;
}

/** 注册表外挂钩子：用量回报 + 预算判断的数据源。缺省无钩子 = 不记账、不设闸（冒烟与旧行为不变）。 */
export interface LlmRegistryHooks {
  /** 每次成功调用后回报用量（六环节 + 绕过调度器的 vision 都经包裹层，一处全收）。 */
  onUsage?: (e: LlmUsageEvent) => void;
  /** 账本读口；与供应商条目上的 budget 一起构成预算闸。不给 = 不设闸。 */
  usage?: LlmUsageReader;
  /** 内置资费表（作者填的模型价优先于它）。 */
  priceTable?: LlmPriceTable | null;
}

/** 环节 → (提供商实例, 模型) 的解析口。调用点依赖此接口而非具体注册表，冒烟可注入 stub；热重载经门面转发。 */
export interface LlmResolver {
  resolve(role: LlmRoleId): ResolvedLlm | null;
  /** 看图能力两开关读数（世界 policy 已叠加）；消费方：选图 caption 门与直接看图门。 */
  media(): Required<LlmMediaSwitches>;
}

export class LlmRegistry implements LlmResolver {
  /** 底层客户端按提供商 id 缓存（同 key/headers 复用连接）；包裹按 '环节|提供商|模型' 缓存（用量按环节归因）。 */
  private instances = new Map<string, LLMProvider>();
  private wrapped = new Map<string, ResolvedLlm>();
  /** 供应商花销缓存（预算判断不必每次查库）：记账后置脏、跨自然日失效。 */
  private spentCache = new Map<string, { day: string; todayCny: number; sinceKey: number; sinceCny: number }>();
  private budgetDirty = new Set<string>();
  /** 已发过 80% 预警 / 超限告警的键（providerId|day），各日各家一次。 */
  private warned = new Set<string>();

  private constructor(
    private file: LlmConfigFile,
    /** provider 构造注入口（冒烟替身用；缺省真工厂）。 */
    private factory: typeof createProvider = createProvider,
    /** 活动世界的策略覆盖（档位/环节/media 逐项覆盖实例级；空对象=全跟随实例级）。 */
    private policy: LlmWorldPolicy = {},
    /** 用量回报 + 预算数据源（缺省无 = 不记账不设闸）。 */
    private hooks: LlmRegistryHooks = {},
  ) {}

  /** 配置文件路径（simulator 直读与 fs watch 共用）。传 dataDir 从实例数据目录取（打包必须——
   *  模块级 DEFAULT_CONFIG_PATH 的 repoRoot 在 bundle 里按目录层级算会错一级，故真实路径一律经 dataDir）。 */
  static configPath(dataDir?: string): string {
    return dataDir ? join(dataDir, 'llm-config.json') : DEFAULT_CONFIG_PATH;
  }

  /** 世界策略文件路径。 */
  static policyPath(dataDir: string, worldId: string): string {
    return join(dataDir, 'worlds', worldId, 'llm-policy.json');
  }

  /** 读某世界的 llm-policy.json（容忍 BOM；无文件/解析失败 = 空策略，全跟随实例级）。 */
  static loadPolicy(dataDir: string, worldId: string): LlmWorldPolicy {
    const file = LlmRegistry.policyPath(dataDir, worldId);
    if (!existsSync(file)) return {};
    try {
      const raw = readFileSync(file, 'utf-8').replace(/^﻿/, '');
      return normalizeLlmPolicy(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  /** 读 data/llm-config.json（v1 自动规范化为 v2）；无文件/无提供商返回 null（= 未配置大模型）。 */
  static load(configPath?: string, policy?: LlmWorldPolicy, hooks?: LlmRegistryHooks): LlmRegistry | null {
    const file = configPath ?? DEFAULT_CONFIG_PATH;
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf-8').replace(/^﻿/, '');
    const cfg = normalizeLlmConfig(JSON.parse(raw));
    if (!cfg.providers.length) return null;
    return new LlmRegistry(cfg, createProvider, policy ?? {}, hooks ?? {});
  }

  /** 从内存配置直建（冒烟/测试用，不读盘；同样过规范化，v1 形态的 fixture 也收）。 */
  static fromConfig(cfg: unknown, factory?: typeof createProvider, policy?: unknown, hooks?: LlmRegistryHooks): LlmRegistry {
    return new LlmRegistry(normalizeLlmConfig(cfg), factory, policy === undefined ? {} : normalizeLlmPolicy(policy), hooks ?? {});
  }

  /** 读内置资费表 data/global-config/llm-prices.json；无文件/坏文件 = null（相关模型按未定价处理）。 */
  static loadPriceTable(): LlmPriceTable | null {
    const file = join(repoRoot, 'data', 'global-config', 'llm-prices.json');
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as LlmPriceTable;
      return Array.isArray(raw?.entries) ? raw : null;
    } catch {
      return null;
    }
  }

  /** 至少有一个环节能解析出可用模型（simulator 以此判定「接了大模型」）。 */
  anyResolvable(): boolean {
    return LLM_ROLES.some((r) => this.resolve(r.id) !== null);
  }

  /** 看图能力两开关（作者显式开启，默认关；世界 policy 逐项覆盖实例级）。 */
  media(): Required<LlmMediaSwitches> {
    return {
      captionEnabled: (this.policy.media?.captionEnabled ?? this.file.media?.captionEnabled) === true,
      directVision: (this.policy.media?.directVision ?? this.file.media?.directVision) === true,
    };
  }

  /** 解析某环节该用的（提供商实例, 模型, 能力）。vision 环节按设计加两道闸：能力标记 + captionEnabled。 */
  resolve(role: LlmRoleId): ResolvedLlm | null {
    // 看图模型必须显式选定（面板上是独立的模型列表，不走档位）——未选不回落默认档
    if (role === 'vision' && !(this.policy.roles?.vision ?? this.file.roles?.vision)) return null;
    const choice = this.choiceOf(role);
    const high = this.policy.highModel ?? this.file.highModel;
    const low = this.policy.lowModel ?? this.file.lowModel;
    let r: ResolvedLlm | null;
    // 回退链对称：high 档不可用（无 key/超预算）也回退 low 档——"贵的那家爆了预算，便宜的那家顶着跑"。
    if (choice === 'high') r = this.resolveRef(high, role) ?? this.resolveRef(low, role);
    else if (choice === 'low') r = this.resolveRef(low, role) ?? this.resolveRef(high, role);
    else r = this.resolveRef(choice, role) ?? this.resolveRef(high, role) ?? this.resolveRef(low, role);
    if (role === 'vision' && r) {
      if (!r.vision) return null; // 绑的模型没标「能看图」，视为不可用
      if (!this.media().captionEnabled) return null; // 图片描述未开启（作者显式开关）
    }
    return r;
  }

  /** 某环节解析结果的一句人话（启动日志用）。 */
  describe(role: LlmRoleId): string {
    const r = this.resolve(role);
    if (r) return `${role}=${r.model}(${this.choiceOf(role)})${r.vision ? '·可看图' : ''}`;
    if (role === 'vision' && !this.media().captionEnabled) return 'vision=关闭（图片描述未开启）';
    if (role === 'vision' && !(this.policy.roles?.vision ?? this.file.roles?.vision)) return 'vision=未选择看图模型';
    return `${role}=不可用(${this.choiceOf(role)})`;
  }

  private choiceOf(role: LlmRoleId): string {
    return this.policy.roles?.[role] ?? this.file.roles?.[role] ?? LLM_ROLES.find((r) => r.id === role)?.defaultChoice ?? 'high';
  }

  /** 解析 '提供商id|模型id' 引用；提供商缺失/无 key/超预算/引用畸形返回 null。 */
  private resolveRef(ref: string | undefined, role: LlmRoleId): ResolvedLlm | null {
    if (!ref || !ref.includes('|')) return null;
    const [providerId, model] = ref.split('|', 2) as [string, string];
    if (!model) return null;
    const entry = this.file.providers.find((p) => p.id === providerId);
    if (!entry?.apiKey) return null;
    // 预算闸（设计 m5-llm-usage-budget.md §4）：这家超限即等同"没填 key"，逐级回退照旧走。
    if (this.overBudget(entry)) return null;

    const cacheKey = `${role}|${ref}`;
    const cached = this.wrapped.get(cacheKey);
    if (cached) return cached;

    const modelEntry: LlmModelEntry | undefined = entry.models.find((m) => m.id === model);
    const inst = this.instanceOf(entry);
    const call = mergeCallParams(entry.defaults, modelEntry?.params);
    // 参数包裹：每次 chat 注入合并后的参数集；调用方显式传的 call 字段仍盖过配置。
    // 用量记账也挂在这一层——全部调用（经调度器的与 vision 直调的）都从这里过，一处全收、按环节归因。
    const wrapped: LLMProvider = {
      chat: async (p) => {
        const res = await inst.chat({ ...p, call: { ...call, ...(p.call ?? {}) } });
        try {
          this.budgetDirty.add(providerId);
          this.hooks.onUsage?.({
            providerId,
            model,
            role,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
          });
        } catch (err) {
          logger.error('LLM 用量回报失败（不影响调用）:', err);
        }
        return res;
      },
    };
    const resolved: ResolvedLlm = { provider: wrapped, model, vision: modelEntry?.vision === true };
    this.wrapped.set(cacheKey, resolved);
    return resolved;
  }

  /**
   * 供应商预算判断（每日 + 总额双层，任一超限即 true）。金额按估算口径（作者价 > 内置表；
   * 未定价模型的用量不计钱）。花销带缓存：记账后置脏、跨自然日失效，不必每次查库。
   */
  private overBudget(entry: LlmProviderEntry): boolean {
    const budget = entry.budget;
    if (!budget || !this.hooks.usage) return false;
    const day = localDay(Date.now());
    const sinceKey = budget.sinceMs ?? 0;
    let c = this.spentCache.get(entry.id);
    if (!c || c.day !== day || c.sinceKey !== sinceKey || this.budgetDirty.has(entry.id)) {
      c = {
        day,
        sinceKey,
        todayCny: budget.dailyCost !== undefined ? this.spendCny(entry, this.hooks.usage.tokensByModelOnDay(entry.id, day)) : 0,
        sinceCny: budget.totalCost !== undefined ? this.spendCny(entry, this.hooks.usage.tokensByModelSince(entry.id, sinceKey)) : 0,
      };
      this.spentCache.set(entry.id, c);
      this.budgetDirty.delete(entry.id);
    }
    const overDaily = budget.dailyCost !== undefined && c.todayCny >= budget.dailyCost;
    const overTotal = budget.totalCost !== undefined && c.sinceCny >= budget.totalCost;
    // 预警与告警各日各家一次：80% 预警、过线告警（面板另有进度条，这里只保日志有迹可查）。
    if (overDaily || overTotal) {
      const k = `over|${entry.id}|${day}`;
      if (!this.warned.has(k)) {
        this.warned.add(k);
        logger.warn(`供应商 ${entry.id} 预算已触发（今日 ¥${c.todayCny.toFixed(2)}${budget.dailyCost !== undefined ? `/${budget.dailyCost}` : ''}，累计 ¥${c.sinceCny.toFixed(2)}${budget.totalCost !== undefined ? `/${budget.totalCost}` : ''}）——该家停用，解析回退接管`);
      }
      return true;
    }
    if (budget.dailyCost !== undefined && c.todayCny >= budget.dailyCost * 0.8) {
      const k = `warn|${entry.id}|${day}`;
      if (!this.warned.has(k)) {
        this.warned.add(k);
        logger.warn(`供应商 ${entry.id} 今日花销已达每日上限的 80%（¥${c.todayCny.toFixed(2)}/${budget.dailyCost}）`);
      }
    }
    return false;
  }

  /** 一组按模型聚合的 token 折算成元（估算口径；未定价模型跳过不计）。 */
  private spendCny(entry: LlmProviderEntry, tokens: Array<{ model: string; inputTokens: number; outputTokens: number }>): number {
    const rate = this.file.usdToCny ?? DEFAULT_USD_TO_CNY;
    let sum = 0;
    for (const t of tokens) {
      const modelEntry = entry.models.find((m) => m.id === t.model);
      const pricing = effectivePricing(modelEntry, t.model, this.hooks.priceTable ?? null);
      const cost = estimateCostCny(t, pricing, rate);
      if (cost !== null) sum += cost;
    }
    return sum;
  }

  private instanceOf(entry: LlmProviderEntry): LLMProvider {
    let inst = this.instances.get(entry.id);
    if (!inst) {
      inst = this.factory(entry.dialect, entry.apiKey, entry.baseUrl || undefined, entry.headers);
      this.instances.set(entry.id, inst);
    }
    return inst;
  }
}

/** 供参数默认合并语义引用（避免调用点重复实现）。 */
export type { LlmCallParams };
