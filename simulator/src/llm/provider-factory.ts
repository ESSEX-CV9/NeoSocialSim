/**
 * Provider 工厂：按提供商来源造一个 LLMProvider 实例。
 * 三家静态接入（simulator 全 node，无浏览器打包约束，不必动态 import）。
 * source=openai 走 DeepSeekProvider——它是 OpenAI 兼容的 chat-completions 实现，配 baseUrl 即接任意兼容网关。
 * baseUrl 透传给各家 SDK（deepseek/openai 必配；claude/gemini 仅在自定义网关时用）。
 */
import type { LlmProviderSource } from '@socialsim/shared';
import type { LLMProvider } from './types.js';
import { ClaudeProvider } from './provider-claude.js';
import { DeepSeekProvider } from './provider-deepseek.js';
import { GeminiProvider } from './provider-gemini.js';

export function createProvider(source: LlmProviderSource, apiKey: string, baseUrl?: string): LLMProvider {
  switch (source) {
    case 'openai':
    case 'deepseek':
      return baseUrl ? new DeepSeekProvider(apiKey, baseUrl) : new DeepSeekProvider(apiKey);
    case 'google':
      return new GeminiProvider(apiKey, baseUrl);
    case 'anthropic':
    default:
      return new ClaudeProvider(apiKey, baseUrl);
  }
}
