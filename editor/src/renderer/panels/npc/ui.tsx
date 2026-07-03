import type { MediaView } from '@socialsim/shared';

/** NPC 设计器各页签共享的取数助手与媒体 URL 拼装（视觉层的共享控件在 renderer/ui.tsx）。 */

export const base = (): string => window.editor.backendUrl;

export async function api(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
): Promise<Response> {
  const url = `${base()}${path}`;
  if (method === 'GET') return fetch(url);
  return fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

export type MediaItem = MediaView;

/** 库内媒体文件经编辑器后端代理显示（renderer 不直连社交站）。 */
export function mediaFileUrl(mediaId: number, worldId: string | null): string {
  return `${base()}/api/media-file/${mediaId}?w=${encodeURIComponent(worldId ?? '')}`;
}

/** 搜图缩略图经编辑器后端代理显示。 */
export function mediaPreviewUrl(externalUrl: string): string {
  return `${base()}/api/media-preview?url=${encodeURIComponent(externalUrl)}`;
}

