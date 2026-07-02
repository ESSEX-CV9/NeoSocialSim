/**
 * 人设话术文件读写（编辑器后端直读写世界文件夹/全局配置，不经社交站、不经模拟器）。
 * 全局默认：data/global-config/persona-prompt.json（入 git）。
 * 每世界逐 NPC 覆盖：data/worlds/<id>/persona-overrides.json（按 handle）。
 * 对指定某人的关系档：data/worlds/<id>/npcs/<handle>/relations/<对方handle>.json（一 NPC 一文件夹）。
 * 模拟器每次生成时重读这些文件，故编辑器存盘即热生效，无需 reload。
 */
import { readFile, writeFile, readdir, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { PersonaBand, PersonaOverride, PersonaOverrides, PersonaPromptConfig } from '@socialsim/shared';

function globalPath(dataDir: string): string {
  return join(dataDir, 'global-config', 'persona-prompt.json');
}
function overridesPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'persona-overrides.json');
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse((await readFile(path, 'utf-8')).replace(/^﻿/, '')) as T;
  } catch {
    return fallback;
  }
}

/** 读全局人设话术（文件缺失返回空结构，由作者从面板填）。 */
export async function readPersonaPrompt(dataDir: string): Promise<PersonaPromptConfig> {
  const raw = await readJson<Partial<PersonaPromptConfig>>(globalPath(dataDir), {});
  return {
    alignment: raw.alignment ?? {},
    traits: raw.traits ?? {},
    mood: raw.mood ?? {},
    rel: raw.rel ?? {},
    extra: raw.extra ?? '',
  };
}

/** 写全局人设话术。 */
export async function writePersonaPrompt(dataDir: string, cfg: PersonaPromptConfig): Promise<PersonaPromptConfig> {
  await writeFile(globalPath(dataDir), JSON.stringify(cfg, null, 2), 'utf-8');
  return cfg;
}

/** 读某世界全部 NPC 覆盖映射（按 handle）。 */
export async function readPersonaOverrides(dataDir: string, worldId: string): Promise<PersonaOverrides> {
  return readJson<PersonaOverrides>(overridesPath(dataDir, worldId), {});
}

/** 写某 NPC 覆盖（空覆盖即删除该条目，恢复全跟随全局）。返回更新后的全表。 */
export async function writePersonaOverride(
  dataDir: string,
  worldId: string,
  handle: string,
  override: PersonaOverride,
): Promise<PersonaOverrides> {
  const all = await readPersonaOverrides(dataDir, worldId);
  if (isEmptyOverride(override)) delete all[handle];
  else all[handle] = override;
  await writeFile(overridesPath(dataDir, worldId), JSON.stringify(all, null, 2), 'utf-8');
  return all;
}

function isEmptyOverride(ov: PersonaOverride | undefined): boolean {
  if (!ov) return true;
  const groups = (['alignment', 'traits', 'mood', 'rel'] as const).every((g) => Object.keys(ov[g] ?? {}).length === 0);
  return groups && ov.extra === undefined;
}

// ─── 对指定某人的关系档（三层顺位的最高层，见 simulator persona-prompt 关系下行桥） ───

function relationsDir(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'npcs', handle, 'relations');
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
  const file = join(dir, `${target}.json`);
  const empty = Object.values(dims ?? {}).every((bands) => (bands ?? []).length === 0);
  if (empty) {
    try { await unlink(file); } catch { /* 不存在即无事 */ }
  } else {
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify(dims, null, 2), 'utf-8');
  }
  return readRelations(dataDir, worldId, handle);
}
