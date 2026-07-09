/**
 * 派系对立表文件读写（data/worlds/<id>/rivals.json）：faction → 对家 faction 名列表，
 * 决定"谁的帖戳到谁"（模拟器 faction-rivals.ts 消费；缺文件用内置默认）。
 * 编辑器直写、世界自包含；JSON 无 BOM。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type FactionRivals = Record<string, string[]>;

function filePath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'rivals.json');
}

/** 读派系对立表。无文件返回空表（模拟器侧此时用内置默认，但作者面板从空起、保存后以文件为准）。 */
export async function readFactions(dataDir: string, worldId: string): Promise<{ rivals: FactionRivals }> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { rivals: {} };
    throw err;
  }
  const doc = JSON.parse(raw) as Record<string, unknown> | null;
  const rivals: FactionRivals = {};
  for (const [k, v] of Object.entries(doc ?? {})) {
    const faction = k.trim();
    if (!faction || !Array.isArray(v)) continue;
    const list = [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))];
    rivals[faction] = list;
  }
  return { rivals };
}

/** 校验并写派系对立表（整文件替换，键按名排序）。返回写后读回结果。 */
export async function writeFactions(dataDir: string, worldId: string, rivals: FactionRivals): Promise<{ rivals: FactionRivals }> {
  const clean: FactionRivals = {};
  for (const [k, v] of Object.entries(rivals ?? {})) {
    const faction = String(k).trim();
    if (!faction) throw new Error('派系名不能为空');
    if (!Array.isArray(v)) throw new Error(`派系「${faction}」的对家必须是列表`);
    clean[faction] = [...new Set(v.filter((x) => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))].filter((r) => r !== faction);
  }
  const sorted: FactionRivals = {};
  for (const k of Object.keys(clean).sort()) sorted[k] = clean[k]!;
  const file = filePath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(sorted, null, 2), 'utf-8');
  return readFactions(dataDir, worldId);
}
