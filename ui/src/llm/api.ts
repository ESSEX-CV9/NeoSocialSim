import type { LlmConfigFile, LlmWorldPolicy, LlmPriceTable, LlmProviderEntry } from '@socialsim/shared';

/** LLM 配置/用量面板的数据层抽象。编辑器与 studio 各给一份实现（前者连编辑器后端、后者经 studio 通用代理连 server admin）。 */
export interface LlmConfigApi {
  getConfig(): Promise<LlmConfigFile>;
  saveConfig(config: LlmConfigFile): Promise<void>;
  fetchModels(provider: LlmProviderEntry): Promise<{ models?: string[]; error?: string }>;
  testConnection(body: { provider: LlmProviderEntry; model: string }): Promise<{
    ok: boolean;
    latencyMs?: number;
    model?: string;
    error?: string;
  }>;
  getPrices(): Promise<LlmPriceTable>;
  getPolicy(): Promise<LlmWorldPolicy>;
  savePolicy(policy: LlmWorldPolicy): Promise<void>;
  /** 用量看板：近 days 天用量（可按世界过滤）。返回形态由 UsagePanel 消费，见其内部类型。 */
  getUsage(days: number, world?: string): Promise<unknown>;
  getUsageSince(providerId: string, sinceMs: number): Promise<unknown>;
}
