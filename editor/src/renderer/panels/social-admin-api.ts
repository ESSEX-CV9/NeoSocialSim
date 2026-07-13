/**
 * 「设置」面板（媒体图源 / 视频工具）数据层：经编辑器后端通用 admin 代理 `/api/social-admin/*`
 * 连社交站 admin 端点（后端带 admin key）。用法与原 studio 的 window.studio.api 一致：
 * 传社交站原始路径（形如 '/api/media-search/config'），此处剥掉前缀拼到代理下。
 */
export async function socialAdmin(method: string, path: string, body?: unknown): Promise<unknown> {
  const rest = path.replace(/^\/api\//, '');
  const res = await fetch(`${window.editor.backendUrl}/api/social-admin/${rest}`, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error((await res.text().catch(() => '')) || `HTTP ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : undefined;
}
