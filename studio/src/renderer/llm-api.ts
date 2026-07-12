import { httpLlmApi } from '@socialsim/ui';

/** studio 侧的 LLM 数据层适配：经通用代理连 server admin `/api/admin/llm-*`（凭 admin key）。 */
export const studioLlmApi = httpLlmApi('/api/admin', (method, path, body) => window.studio.api(method, path, body));
