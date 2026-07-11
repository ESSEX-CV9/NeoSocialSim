/**
 * 真人玩家档案文件读写（data/worlds/<id>/players/<handle>/profile.yaml，设计 docs/m5-player-presence.md §2）：
 * 玩家给自己写的元描述——他在这个世界里是谁。作者在「真人玩家」面板编辑。纯资料源：剧情 agent 全读、
 * NPC 侧经 CA 按层级筛。整档替换、原子落盘（tmp+rename）、无 BOM；facts 只留合法层级。
 */
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import type { PlayerFactVisibility, PlayerProfile } from '@socialsim/shared';

const VALID_VIS: readonly PlayerFactVisibility[] = ['common', 'insider', 'private'];

function normHandle(handle: string): string {
  return handle.trim().replace(/^@/, '').toLowerCase();
}

function filePath(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'players', normHandle(handle), 'profile.yaml');
}

function sanitize(raw: unknown): PlayerProfile {
  const r = (raw ?? {}) as Record<string, unknown>;
  const out: PlayerProfile = {};
  if (typeof r.name === 'string' && r.name.trim()) out.name = r.name.trim();
  if (typeof r.persona === 'string' && r.persona.trim()) out.persona = r.persona.trim();
  if (Array.isArray(r.facts)) {
    const facts = r.facts
      .map((f) => f as { text?: unknown; visibility?: unknown })
      .filter((f) => typeof f.text === 'string' && (f.text as string).trim() && VALID_VIS.includes(f.visibility as PlayerFactVisibility))
      .map((f) => ({ text: (f.text as string).trim(), visibility: f.visibility as PlayerFactVisibility }));
    if (facts.length) out.facts = facts;
  }
  return out;
}

/** 读某真人玩家的档案。无文件/坏文件返回空档。 */
export async function readPlayerFile(dataDir: string, worldId: string, handle: string): Promise<PlayerProfile> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId, handle), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return {};
    throw err;
  }
  try {
    return sanitize(yaml.load(raw));
  } catch {
    return {};
  }
}

/** 整档替换（原子）。返回写后的读回结果。 */
export async function writePlayerFile(dataDir: string, worldId: string, handle: string, profile: Partial<PlayerProfile>): Promise<PlayerProfile> {
  const doc = sanitize(profile);
  const file = filePath(dataDir, worldId, handle);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, yaml.dump(doc, { lineWidth: -1 }), 'utf-8');
  await rename(tmp, file);
  return readPlayerFile(dataDir, worldId, handle);
}

/** 列出有档案的真人玩家 handle（players/ 下的子目录）。 */
export async function listPlayerHandles(dataDir: string, worldId: string): Promise<string[]> {
  const dir = join(dataDir, 'worlds', worldId, 'players');
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name.toLowerCase());
  } catch {
    return [];
  }
}
