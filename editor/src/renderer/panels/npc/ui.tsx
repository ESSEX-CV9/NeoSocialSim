import type { ReactNode } from 'react';
import type { MediaView } from '@socialsim/shared';

/** NPC 设计器各页签共享的样式、取数助手、媒体 URL 拼装。 */

export const input =
  'bg-(--chip) border border-(--border) rounded px-2 py-1 text-xs text-(--text) outline-none focus:border-(--blue)';
export const btn =
  'px-2 py-1 text-xs rounded-lg bg-(--chip) border border-(--border) text-(--text) hover:bg-[#2a2e33] cursor-pointer disabled:opacity-50';
export const btnPrimary =
  'px-2 py-1 text-xs rounded-lg bg-(--blue) border border-(--blue) text-white cursor-pointer disabled:opacity-50';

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

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <label className="block text-(--dim) text-[11px] mb-1">{label}</label>
      {children}
    </div>
  );
}
