import type { LlmConfigApi } from './api.js';
import type { LlmConfigFile, LlmWorldPolicy, LlmPriceTable } from '@socialsim/shared';

/** 发一个请求并返回解析后的 JSON（或 undefined）。编辑器给"连自己后端"的实现、studio 给"通用代理连 server admin"的实现。 */
export type RequestFn = (method: string, path: string, body?: unknown) => Promise<unknown>;

/**
 * 由 prefix + request 拼出一份 LlmConfigApi。两处唯一差别是路径前缀：
 * 编辑器后端 `/api/llm-*`，server admin `/api/admin/llm-*`。fetch-models/test 的请求体由 provider 现算（两处一致，收敛于此）。
 */
export function httpLlmApi(prefix: string, request: RequestFn): LlmConfigApi {
  return {
    getConfig: () => request('GET', `${prefix}/llm-config`) as Promise<LlmConfigFile>,
    saveConfig: async (config) => {
      await request('PUT', `${prefix}/llm-config`, config);
    },
    fetchModels: (p) =>
      request('POST', `${prefix}/llm-config/fetch-models`, {
        // v1 兼容的 source：openai 协议且 baseUrl 指向 deepseek 报 'deepseek'，否则用 dialect；服务端只用它定缺省地址。
        source: p.dialect === 'openai' && p.baseUrl.includes('deepseek') ? 'deepseek' : p.dialect,
        apiKey: p.apiKey,
        baseUrl: p.baseUrl || undefined,
        providerId: p.id,
      }) as Promise<{ models?: string[]; error?: string }>,
    testConnection: ({ provider: p, model }) =>
      request('POST', `${prefix}/llm-config/test`, {
        providerId: p.id,
        dialect: p.dialect,
        ...(p.apiKey && !p.apiKey.includes('...') ? { apiKey: p.apiKey } : {}),
        ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
        ...(p.headers ? { headers: p.headers } : {}),
        ...(model ? { model } : {}),
      }) as Promise<{ ok: boolean; latencyMs?: number; model?: string; error?: string }>,
    getPrices: () => request('GET', `${prefix}/llm-prices`) as Promise<LlmPriceTable>,
    getPolicy: () => request('GET', `${prefix}/llm-policy`) as Promise<LlmWorldPolicy>,
    savePolicy: async (policy) => {
      await request('PUT', `${prefix}/llm-policy`, policy);
    },
    getUsage: (days, world) =>
      request('GET', `${prefix}/llm-usage?days=${days}${world ? `&world=${encodeURIComponent(world)}` : ''}`),
    getUsageSince: (providerId, sinceMs) =>
      request('GET', `${prefix}/llm-usage/since?providerId=${encodeURIComponent(providerId)}&sinceMs=${sinceMs}`),
  };
}
