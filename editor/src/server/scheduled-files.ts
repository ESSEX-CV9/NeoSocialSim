/**
 * 排程帖文件读写（data/worlds/<id>/scheduled-posts.json，作者在时间轴上「排未来」的待发帖）。
 * 编辑器直写、世界自包含；模拟器 ScheduledPublisher 每 tick 现读该文件、到点用 admin 代理发帖放出，
 * 已发防重的账本由模拟器独占（npc-state.db），不回写本文件——两者不争同一文件。
 * JSON 无 BOM（给 Node 读）。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ScheduledPost } from '@socialsim/shared';

function filePath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'scheduled-posts.json');
}

/** 读排程帖。无文件返回空列表。坏条目跳过（与模拟器加载同口径）。 */
export async function readScheduled(dataDir: string, worldId: string): Promise<{ posts: ScheduledPost[] }> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { posts: [] };
    throw err;
  }
  const doc = JSON.parse(raw) as { posts?: Array<Record<string, unknown>> } | null;
  const posts: ScheduledPost[] = [];
  for (const p of doc?.posts ?? []) {
    const id = typeof p.id === 'string' ? p.id.trim() : '';
    const authorHandle = typeof p.authorHandle === 'string' ? p.authorHandle.trim() : '';
    const content = typeof p.content === 'string' ? p.content.trim() : '';
    const atSim = typeof p.atSim === 'number' && Number.isFinite(p.atSim) ? p.atSim : null;
    if (!id || !authorHandle || !content || atSim === null) continue;
    posts.push({
      id,
      authorHandle,
      content,
      atSim,
      ...(typeof p.replyToId === 'number' ? { replyToId: p.replyToId } : {}),
      ...(typeof p.quoteOfId === 'number' ? { quoteOfId: p.quoteOfId } : {}),
    });
  }
  return { posts };
}

/** 校验并写排程帖（整文件替换，按时间排序）。返回写后读回结果。 */
export async function writeScheduled(
  dataDir: string,
  worldId: string,
  posts: ScheduledPost[],
): Promise<{ posts: ScheduledPost[] }> {
  const seen = new Set<string>();
  for (const p of posts) {
    if (!p.id?.trim() || !p.authorHandle?.trim() || !p.content?.trim()) {
      throw new Error('每条排程帖的 id/authorHandle/content 必填');
    }
    if (!Number.isFinite(p.atSim)) throw new Error(`排程帖「${p.id}」缺发布时间`);
    if (seen.has(p.id)) throw new Error(`排程帖 id 重复：${p.id}`);
    seen.add(p.id);
  }
  const doc = {
    posts: [...posts]
      .sort((a, b) => a.atSim - b.atSim)
      .map((p) => ({
        id: p.id,
        authorHandle: p.authorHandle,
        content: p.content,
        atSim: p.atSim,
        ...(p.replyToId !== undefined ? { replyToId: p.replyToId } : {}),
        ...(p.quoteOfId !== undefined ? { quoteOfId: p.quoteOfId } : {}),
      })),
  };
  const file = filePath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2), 'utf-8');
  return readScheduled(dataDir, worldId);
}
