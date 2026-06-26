/**
 * 人设话术文件读写（编辑器后端直读写世界文件夹/全局配置，不经社交站、不经模拟器）。
 * 全局默认：data/global-config/persona-prompt.json（入 git）。
 * 每世界逐 NPC 覆盖：data/worlds/<id>/persona-overrides.json（按 handle）。
 * 模拟器 PersonaPromptService 每次生成时重读这些文件，故编辑器存盘即热生效，无需 reload。
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PersonaOverride, PersonaOverrides, PersonaPromptConfig } from '@socialsim/shared';

const EMPTY_GLOBAL: PersonaPromptConfig = { alignment: {}, traits: {}, mood: {}, extra: '' };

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
  const groups = (['alignment', 'traits', 'mood'] as const).every((g) => Object.keys(ov[g] ?? {}).length === 0);
  return groups && ov.extra === undefined;
}
