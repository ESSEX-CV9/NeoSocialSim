/**
 * 确定性层调参读写：全局默认 data/global-config/defaults.json（只读参考）+ 世界覆盖
 * data/worlds/<id>/tuning.json（可写，深合并覆盖默认）。面板据此做"分组浏览 + 默认值对照 + 世界级覆盖"。
 * JSON 无 BOM。
 */
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';

type Json = unknown;

function defaultsPath(dataDir: string): string {
  return join(dataDir, 'global-config', 'defaults.json');
}
function worldTuningPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'tuning.json');
}

async function readJsonOrNull(file: string): Promise<Json> {
  try {
    return JSON.parse((await readFile(file, 'utf-8')).replace(/^﻿/, '')) as Json;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw err;
  }
}

/** 读全局默认 + 世界覆盖。默认缺失是异常（应入 git）；世界覆盖缺失=空对象。 */
export async function readTuning(dataDir: string, worldId: string): Promise<{ defaults: Json; overrides: Json }> {
  const defaults = (await readJsonOrNull(defaultsPath(dataDir))) ?? {};
  const overrides = (await readJsonOrNull(worldTuningPath(dataDir, worldId))) ?? {};
  return { defaults, overrides };
}

/** 校验并写世界覆盖（整文件替换）。overrides 必须是普通对象。返回写后读回结果。 */
export async function writeTuning(dataDir: string, worldId: string, overrides: Json): Promise<{ defaults: Json; overrides: Json }> {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('tuning 覆盖必须是对象');
  }
  const file = worldTuningPath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  // 原子写：先写 .tmp 再 rename（同目录 rename 原子），模拟器 fs-watch 永不读到半截文件。
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(overrides, null, 2), 'utf-8');
  await rename(tmp, file);
  return readTuning(dataDir, worldId);
}
