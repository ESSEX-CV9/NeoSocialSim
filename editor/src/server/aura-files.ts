/**
 * 真人玩家册配置文件读写（data/worlds/<id>/aura.json，设计 design.md「拟真性防护·光环旋钮」）：
 * handle → 光环档位（现实/温和关注/主角光环）。文件即数据：作者在「真人玩家 · 光环」面板改、这里落盘；
 * 模拟器每次观察时现读，存盘即生效。原子落盘（tmp+rename）、无 BOM。只保留合法档位、handle 归一化小写。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AuraConfig, AuraTier } from '@socialsim/shared';

const VALID_TIERS: readonly AuraTier[] = ['realistic', 'gentle', 'protagonist'];

function filePath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'aura.json');
}

function sanitize(raw: Partial<AuraConfig> | undefined): AuraConfig {
  const entries: Record<string, AuraTier> = {};
  for (const [handle, tier] of Object.entries(raw?.entries ?? {})) {
    const h = String(handle).trim().replace(/^@/, '').toLowerCase();
    if (h && VALID_TIERS.includes(tier as AuraTier)) entries[h] = tier as AuraTier;
  }
  return { entries };
}

/** 读真人玩家册。缺文件/坏文件 = 空册（与模拟器读取同口径）。 */
export async function readAuraFile(dataDir: string, worldId: string): Promise<AuraConfig> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { entries: {} };
    throw err;
  }
  try {
    return sanitize(JSON.parse(raw) as Partial<AuraConfig>);
  } catch {
    return { entries: {} };
  }
}

/** 写真人玩家册（整文件替换、原子）。返回写后的读回结果。 */
export async function writeAuraFile(dataDir: string, worldId: string, cfg: Partial<AuraConfig>): Promise<AuraConfig> {
  const doc = sanitize(cfg);
  const file = filePath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf-8');
  await rename(tmp, file);
  return readAuraFile(dataDir, worldId);
}
