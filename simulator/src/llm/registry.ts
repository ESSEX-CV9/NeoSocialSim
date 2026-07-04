import { readFileSync, existsSync } from 'fs';
import { resolve as resolvePath, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  LLM_ROLES,
  mergeCallParams,
  normalizeLlmConfig,
  normalizeLlmPolicy,
  type LlmCallParams,
  type LlmConfigFile,
  type LlmMediaSwitches,
  type LlmModelEntry,
  type LlmProviderEntry,
  type LlmRoleId,
  type LlmWorldPolicy,
} from '@socialsim/shared';
import type { LLMProvider } from './types.js';
import { createProvider } from './provider-factory.js';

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

/** 环节 → (提供商实例, 模型) 的解析口。调用点依赖此接口而非具体注册表，冒烟可注入 stub；热重载经门面转发。 */
export interface LlmResolver {
  resolve(role: LlmRoleId): ResolvedLlm | null;
  /** 看图能力两开关读数（世界 policy 已叠加）；消费方：选图 caption 门与直接看图门。 */
  media(): Required<LlmMediaSwitches>;
}

export class LlmRegistry implements LlmResolver {
  /** 底层客户端按提供商 id 缓存（同 key/headers 复用连接）；包裹按 '提供商|模型' 缓存（参数随模型不同）。 */
  private instances = new Map<string, LLMProvider>();
  private wrapped = new Map<string, ResolvedLlm>();

  private constructor(
    private file: LlmConfigFile,
    /** provider 构造注入口（冒烟替身用；缺省真工厂）。 */
    private factory: typeof createProvider = createProvider,
    /** 活动世界的策略覆盖（档位/环节/media 逐项覆盖实例级；空对象=全跟随实例级）。 */
    private policy: LlmWorldPolicy = {},
  ) {}

  /** 配置文件路径（simulator 直读与 fs watch 共用）。 */
  static configPath(): string {
    return DEFAULT_CONFIG_PATH;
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
  static load(configPath?: string, policy?: LlmWorldPolicy): LlmRegistry | null {
    const file = configPath ?? DEFAULT_CONFIG_PATH;
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf-8').replace(/^﻿/, '');
    const cfg = normalizeLlmConfig(JSON.parse(raw));
    if (!cfg.providers.length) return null;
    return new LlmRegistry(cfg, createProvider, policy ?? {});
  }

  /** 从内存配置直建（冒烟/测试用，不读盘；同样过规范化，v1 形态的 fixture 也收）。 */
  static fromConfig(cfg: unknown, factory?: typeof createProvider, policy?: unknown): LlmRegistry {
    return new LlmRegistry(normalizeLlmConfig(cfg), factory, policy === undefined ? {} : normalizeLlmPolicy(policy));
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
    if (choice === 'high') r = this.resolveRef(high);
    else if (choice === 'low') r = this.resolveRef(low) ?? this.resolveRef(high);
    else r = this.resolveRef(choice) ?? this.resolveRef(high);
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

  /** 解析 '提供商id|模型id' 引用；提供商缺失/无 key/引用畸形返回 null。 */
  private resolveRef(ref: string | undefined): ResolvedLlm | null {
    if (!ref || !ref.includes('|')) return null;
    const [providerId, model] = ref.split('|', 2) as [string, string];
    if (!model) return null;
    const entry = this.file.providers.find((p) => p.id === providerId);
    if (!entry?.apiKey) return null;

    const cached = this.wrapped.get(ref);
    if (cached) return cached;

    const modelEntry: LlmModelEntry | undefined = entry.models.find((m) => m.id === model);
    const inst = this.instanceOf(entry);
    const call = mergeCallParams(entry.defaults, modelEntry?.params);
    // 参数包裹：每次 chat 注入合并后的参数集；调用方显式传的 call 字段仍盖过配置
    const wrapped: LLMProvider = {
      chat: (p) => inst.chat({ ...p, call: { ...call, ...(p.call ?? {}) } }),
    };
    const resolved: ResolvedLlm = { provider: wrapped, model, vision: modelEntry?.vision === true };
    this.wrapped.set(ref, resolved);
    return resolved;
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
