import type { LlmReasoningEffort } from '@socialsim/shared';
import type { LlmImage } from './types.js';

/**
 * provider 层共享小件（设计 docs/llm-layer/m5-llm-provider-config.md §2）：
 * 重试判定与退避、思考强度映射、strict 工具 schema 变换、URL 图像取回。
 */

/** 可重试判定：仅 429 / 5xx / 网络中断（参数类 4xx 不重试）。 */
export function isRetryableError(err: unknown): boolean {
  const e = err as { status?: number; code?: string; name?: string; cause?: { code?: string } };
  if (typeof e?.status === 'number') return e.status === 429 || e.status >= 500;
  const code = e?.code ?? e?.cause?.code;
  if (typeof code === 'string') {
    return ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ABORT_ERR'].includes(code);
  }
  return e?.name === 'AbortError' || e?.name === 'TimeoutError' || e?.name === 'APIConnectionError';
}

/**
 * 手动重试环（google 协议用；anthropic/openai 走 SDK 自带的每请求 maxRetries）。
 * 指数退避 1s/2s/4s…；不可重试错误立抛。
 */
export async function withRetry<T>(fn: () => Promise<T>, maxRetries: number): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !isRetryableError(err)) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw lastErr;
}

/** anthropic 协议的思考映射：adaptive + output_config.effort（budget_tokens 已废弃，不用）。 */
export function anthropicEffort(effort: LlmReasoningEffort): 'low' | 'medium' | 'high' | 'xhigh' | null {
  switch (effort) {
    case 'none': return null;
    case 'minimal':
    case 'low': return 'low';
    case 'medium': return 'medium';
    case 'high': return 'high';
    case 'xhigh': return 'xhigh';
  }
}

/** google 协议的思考映射：thinkingLevel（none 用 thinkingBudget:0 关闭；xhigh 封顶 HIGH）。 */
export function googleThinkingLevel(effort: LlmReasoningEffort): 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' | null {
  switch (effort) {
    case 'none': return null;
    case 'minimal': return 'MINIMAL';
    case 'low': return 'LOW';
    case 'medium': return 'MEDIUM';
    case 'high': return 'HIGH';
    case 'xhigh': return 'HIGH';
  }
}

/**
 * strict 工具的 schema 变换（openai/anthropic 同要求）：递归加 additionalProperties:false，
 * 对象的 required 补齐为全部 properties（strict 模式的硬性约定——可选参数语义会变为必填，
 * 故 strictTools 是作者按模型显式开启的开关，不默认开）。
 */
export function toStrictSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const out = { ...(node as Record<string, unknown>) };
    if (out.type === 'object') {
      out.additionalProperties = false;
      if (out.properties && typeof out.properties === 'object') {
        const props = out.properties as Record<string, unknown>;
        out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, walk(v)]));
        out.required = Object.keys(props);
      }
    } else if (out.type === 'array' && out.items) {
      out.items = walk(out.items);
    }
    return out;
  };
  return walk(schema) as Record<string, unknown>;
}

/** URL 图像取回转 base64（google 协议不吃 URL；本地媒体 URL 由调用方先补成绝对地址）。 */
export async function fetchImageAsBase64(url: string): Promise<{ mimeType: string; data: string }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`取图失败 ${res.status}: ${url.slice(0, 120)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { mimeType: res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg', data: buf.toString('base64') };
}

/** 图像转 data URL（openai 协议的 image_url 载体）。 */
export function toDataUrl(img: LlmImage): string | null {
  if (img.url) return img.url;
  if (img.data) return `data:${img.mimeType ?? 'image/jpeg'};base64,${img.data}`;
  return null;
}
