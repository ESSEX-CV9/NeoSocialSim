import { readFileSync, existsSync } from 'fs';
import { resolve as resolvePath, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { LLM_ROLES, type LlmConfigFile, type LlmRoleId } from '@socialsim/shared';
import type { LLMProvider } from './types.js';
import { createProvider } from './provider-factory.js';

/**
 * LLM 注册表：解析 data/llm-config.json 的完整形态（多提供商 + High/Low 档 + 环节表 roles），
 * 按「调用环节」解析出该用的（提供商实例, 模型）。提供商实例按 id 惰性创建并缓存，几家可并存——
 * 取代旧 loadLLMConfig 折叠成单提供商的有损简化（那版在 High/Low 分属两家时会拿 High 的提供商配 Low 的模型名）。
 *
 * 环节的模型选择 roles[环节] = 'high' | 'low' | '提供商id|模型id'；缺省用环节元数据的 defaultChoice
 * （ca=high / rp=high / status=low）。引用无效（提供商不存在/无 key/引用畸形）逐级回退：直指 → high 档 → null，
 * 返回 null 的环节由调用方按既有降级路径处理（跳过/回落模板）。
 */

const repoRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const DEFAULT_CONFIG_PATH = join(repoRoot, 'data', 'llm-config.json');

export interface ResolvedLlm {
  provider: LLMProvider;
  model: string;
}

/** 环节 → (提供商实例, 模型) 的解析口。调用点依赖此接口而非具体注册表，冒烟可注入 stub。 */
export interface LlmResolver {
  resolve(role: LlmRoleId): ResolvedLlm | null;
}

export class LlmRegistry implements LlmResolver {
  private instances = new Map<string, LLMProvider>();

  private constructor(private file: LlmConfigFile) {}

  /** 读 data/llm-config.json；无文件/无提供商返回 null（= 未配置大模型）。 */
  static load(configPath?: string): LlmRegistry | null {
    const file = configPath ?? DEFAULT_CONFIG_PATH;
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf-8').replace(/^﻿/, '');
    const cfg = JSON.parse(raw) as LlmConfigFile;
    if (!cfg.providers?.length) return null;
    return new LlmRegistry(cfg);
  }

  /** 从内存配置直建（冒烟/测试用，不读盘）。 */
  static fromConfig(cfg: LlmConfigFile): LlmRegistry {
    return new LlmRegistry(cfg);
  }

  /** 至少有一个环节能解析出可用模型（simulator 以此判定「接了大模型」）。 */
  anyResolvable(): boolean {
    return LLM_ROLES.some((r) => this.resolve(r.id) !== null);
  }

  /** 解析某环节该用的（提供商实例, 模型）。 */
  resolve(role: LlmRoleId): ResolvedLlm | null {
    const choice = this.choiceOf(role);
    if (choice === 'high') return this.resolveRef(this.file.highModel);
    if (choice === 'low') return this.resolveRef(this.file.lowModel) ?? this.resolveRef(this.file.highModel);
    return this.resolveRef(choice) ?? this.resolveRef(this.file.highModel);
  }

  /** 某环节解析结果的一句人话（启动日志用）。 */
  describe(role: LlmRoleId): string {
    const r = this.resolve(role);
    return r ? `${role}=${r.model}(${this.choiceOf(role)})` : `${role}=不可用(${this.choiceOf(role)})`;
  }

  private choiceOf(role: LlmRoleId): string {
    return this.file.roles?.[role] ?? LLM_ROLES.find((r) => r.id === role)?.defaultChoice ?? 'high';
  }

  /** 解析 '提供商id|模型id' 引用；提供商缺失/无 key/引用畸形返回 null。 */
  private resolveRef(ref: string | undefined): ResolvedLlm | null {
    if (!ref || !ref.includes('|')) return null;
    const [providerId, model] = ref.split('|', 2) as [string, string];
    if (!model) return null;
    const entry = this.file.providers.find((p) => p.id === providerId);
    if (!entry?.apiKey) return null;
    let inst = this.instances.get(entry.id);
    if (!inst) {
      inst = createProvider(entry.source, entry.apiKey, entry.baseUrl || undefined);
      this.instances.set(entry.id, inst);
    }
    return { provider: inst, model };
  }
}
