/**
 * 自动导演配置文件读写（data/worlds/<id>/gm.json，设计 docs/llm-layer/m5-gm-director.md §6）：
 * 开关 + 长期导演方针。文件即数据：作者在时间轴「自动导演」区改、这里落盘；
 * 模拟器每次唤醒检查时现读，存盘即生效。原子落盘（tmp+rename）、无 BOM。
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GmConfig } from '@socialsim/shared';

function filePath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'gm.json');
}

/** 读自动导演配置。缺文件/坏文件 = 关（与模拟器读取同口径）。 */
export async function readGmFile(dataDir: string, worldId: string): Promise<GmConfig> {
  let raw: string;
  try {
    raw = (await readFile(filePath(dataDir, worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { enabled: false };
    throw err;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<GmConfig>;
    return {
      enabled: parsed.enabled === true,
      ...(typeof parsed.standingGuidance === 'string' && parsed.standingGuidance.trim()
        ? { standingGuidance: parsed.standingGuidance.trim() }
        : {}),
    };
  } catch {
    return { enabled: false };
  }
}

/** 写自动导演配置（整文件替换、原子）。返回写后的读回结果。 */
export async function writeGmFile(dataDir: string, worldId: string, cfg: Partial<GmConfig>): Promise<GmConfig> {
  const guidance = typeof cfg.standingGuidance === 'string' ? cfg.standingGuidance.trim() : '';
  const doc: GmConfig = { enabled: cfg.enabled === true, ...(guidance ? { standingGuidance: guidance } : {}) };
  const file = filePath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf-8');
  await rename(tmp, file);
  return readGmFile(dataDir, worldId);
}
