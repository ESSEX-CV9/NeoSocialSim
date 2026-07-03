/**
 * Provider 工厂：按渠道协议造一个 LLMProvider 实例（设计 docs/llm-layer/m5-llm-provider-config.md §1.1）。
 * 协议而非厂牌：openai = chat-completions 兼容协议（DeepSeek 与各类网关/反代都走它，baseUrl 决定连谁）。
 * headers 为供应商级自定义请求头（走网关的鉴权/路由头），随每次请求附带。
 */
import type { LlmDialect } from '@socialsim/shared';
import type { LLMProvider } from './types.js';
import { ClaudeProvider } from './provider-claude.js';
import { OpenAICompatProvider } from './provider-openai.js';
import { OpenAIResponsesProvider } from './provider-openai-responses.js';
import { GeminiProvider } from './provider-gemini.js';

export function createProvider(dialect: LlmDialect, apiKey: string, baseUrl?: string, headers?: Record<string, string>): LLMProvider {
  switch (dialect) {
    case 'openai':
      return new OpenAICompatProvider(apiKey, baseUrl, headers);
    case 'openai-responses':
      return new OpenAIResponsesProvider(apiKey, baseUrl, headers);
    case 'google':
      return new GeminiProvider(apiKey, baseUrl, headers);
    case 'anthropic':
    default:
      return new ClaudeProvider(apiKey, baseUrl, headers);
  }
}
