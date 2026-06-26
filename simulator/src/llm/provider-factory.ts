/**
 * Provider 工厂：从已解析的 LLMConfig 造一个 LLMProvider。
 * 三家静态接入（simulator 全 node，无浏览器打包约束，不必动态 import）。
 * baseUrl 透传给各家 SDK（deepseek 必用；claude/gemini 仅在配置了自定义网关时用）。
 */
import type { LLMConfig, LLMProvider } from './types.js';
import { ClaudeProvider } from './provider-claude.js';
import { DeepSeekProvider } from './provider-deepseek.js';
import { GeminiProvider } from './provider-gemini.js';

export function createProvider(config: LLMConfig): LLMProvider {
  switch (config.provider) {
    case 'deepseek':
      return config.baseUrl ? new DeepSeekProvider(config.apiKey, config.baseUrl) : new DeepSeekProvider(config.apiKey);
    case 'gemini':
      return new GeminiProvider(config.apiKey, config.baseUrl);
    case 'claude':
    default:
      return new ClaudeProvider(config.apiKey, config.baseUrl);
  }
}
