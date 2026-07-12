import { httpLlmApi, type RequestFn } from '@socialsim/ui';

/** 编辑器侧的 LLM 数据层适配：连编辑器后端 `/api/llm-*`（后端再代理 admin / 读世界文件 / 读账本）。供 LLM 配置与用量两个面板共用。 */
const request: RequestFn = async (method, path, body) => {
  const res = await fetch(`${window.editor.backendUrl}${path}`, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : undefined;
};

export const editorLlmApi = httpLlmApi('/api', request);
