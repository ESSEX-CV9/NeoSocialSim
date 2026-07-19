/**
 * 对指定某人的关系专属档读写（编辑器后端直读写世界文件夹，不经社交站、不经模拟器）。
 * 位置：data/worlds/<id>/npcs/<handle>/relations/<对方handle>.json（一 NPC 一文件夹）。
 * 关系下行桥三层顺位的最高层（见 simulator persona-prompt）；模拟器每次生成时重读，存盘即热生效。
 *
 * 注：旧的人设话术全局默认（persona-prompt.json）与逐 NPC 覆盖（persona-overrides.json）随
 * 「变量面板」重构退役（迁入 variable-files.ts 的世界卡/角色文件），本模块只留关系专属档。
 */
import { readFile, writeFile, readdir, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { PersonaBand } from '@socialsim/shared';

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse((await readFile(path, 'utf-8')).replace(/^﻿/, '')) as T;
  } catch {
    return fallback;
  }
}

/** handle/target 只允许合法字符，挡住 '../' 之类越界写（与 npc-rp-files 同口径）。 */
function safeHandle(h: string): string {
  if (!/^[A-Za-z0-9_]{1,40}$/.test(h)) throw new Error(`非法 handle: ${h}`);
  return h;
}

function relationsDir(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'npcs', safeHandle(handle), 'relations');
}

/** 读某 NPC 的全部指定对象关系档：对方 handle → （维度 → 分档表）。 */
export async function readRelations(
  dataDir: string,
  worldId: string,
  handle: string,
): Promise<Record<string, Record<string, PersonaBand[]>>> {
  const dir = relationsDir(dataDir, worldId, handle);
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.json'));
  } catch {
    return {}; // 目录不存在 = 还没写过任何专属关系
  }
  const out: Record<string, Record<string, PersonaBand[]>> = {};
  for (const f of files) {
    const target = f.slice(0, -'.json'.length);
    out[target] = await readJson<Record<string, PersonaBand[]>>(join(dir, f), {});
  }
  return out;
}

/** 写某 NPC 对某对象的关系档；空（无任何维度分档）即删除该文件。返回更新后的全表。 */
export async function writeRelation(
  dataDir: string,
  worldId: string,
  handle: string,
  target: string,
  dims: Record<string, PersonaBand[]>,
): Promise<Record<string, Record<string, PersonaBand[]>>> {
  const dir = relationsDir(dataDir, worldId, handle);
  const file = join(dir, `${safeHandle(target)}.json`);
  const empty = Object.values(dims ?? {}).every((bands) => (bands ?? []).length === 0);
  if (empty) {
    try { await unlink(file); } catch { /* 不存在即无事 */ }
  } else {
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify(dims, null, 2), 'utf-8');
  }
  return readRelations(dataDir, worldId, handle);
}
