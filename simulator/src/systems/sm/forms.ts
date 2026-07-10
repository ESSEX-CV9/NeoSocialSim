import fs from 'node:fs';
import path from 'node:path';
import type { PostFormCategory, PostFormsConfig, PostFormOverrides } from '@socialsim/shared';
import type { Entity } from '../../ecs/types.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import { weightedPick } from '../../content-pool/assembler.js';
import { req } from './util.js';

/**
 * 半 LLM 发帖形态抽样（设计 docs/llm-layer/m5-context-assembly.md §5.1/§5.3）：
 * 引擎按形态类别注册表种子化抽样出本次形态指令（类别 + 篇幅档 + 配图张数），
 * 类别与篇幅写进 RP 任务块、配图张数经媒体工具注入闸执行——随机性由引擎持有，LLM 不掷骰子。
 *
 * 注册表两层（同下行桥范式）：全局 data/global-config/post-forms.json
 * + 角色覆盖 data/worlds/<id>/post-form-overrides.json[handle]（逐类别逐字段并入；
 * 覆盖出现全局没有的类别名时须给全字段，视为该角色专属类别）。
 *
 * 近期形态降权：最近 forms.recentWindow 次用过的类别按出现次数乘 forms.noveltyPenalty 降权
 * （刚发过长文就少抽长文），记录随内态持久化（entity.recentForms）。
 *
 * 纯 LLM 不吃本抽样（形态由语境塑形）；纯模拟器的模板路径有自己的体裁挑选（content.ts pickGenre）。
 */

export interface SampledForm {
  category: string;
  desc: string;
  lengthTier: string;
  /** 0 = 本帖不配图（不注入媒体工具）。 */
  mediaCount: number;
  /** 媒体形态（缺省=图；'video' = 抽中视频帖，注入闸带 kind、措辞方拿到 search_video）。 */
  mediaKind?: 'video';
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    let text = fs.readFileSync(filePath, 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // 容忍 BOM
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function isCompleteCategory(c: Partial<PostFormCategory>): c is PostFormCategory {
  return typeof c.weight === 'number' && typeof c.desc === 'string' && !!c.length && typeof c.mediaProb === 'number' && Array.isArray(c.mediaCount);
}

/** 加载并合并该角色生效的形态类别表。注册表缺失/为空时返回 []（调用方按无形态指令处理，不阻塞发帖）。 */
export function loadFormsFor(entity: Entity, dataDir: string, worldId: string): Array<PostFormCategory & { name: string }> {
  const global = readJsonFile<PostFormsConfig>(path.join(dataDir, 'global-config', 'post-forms.json'), {});
  const overrides = readJsonFile<PostFormOverrides>(path.join(dataDir, 'worlds', worldId, 'post-form-overrides.json'), {});
  const mine = overrides[entity.profile.handle] ?? {};
  const merged: Array<PostFormCategory & { name: string }> = [];
  for (const [name, def] of Object.entries(global)) {
    merged.push({ name, ...def, ...(mine[name] ?? {}) });
  }
  for (const [name, def] of Object.entries(mine)) {
    if (!(name in global) && isCompleteCategory(def)) merged.push({ name, ...def });
  }
  return merged;
}

/** 种子化抽一个形态指令。注册表为空/全零权重返回 null（本帖无形态指令，写手自便）。 */
export function samplePostForm(
  entity: Entity,
  rng: () => number,
  tuning: TuningService,
  dataDir: string,
): SampledForm | null {
  const worldId = tuning.worldId;
  if (!worldId) return null;
  const cats = loadFormsFor(entity, dataDir, worldId).filter((c) => c.weight > 0);
  if (!cats.length) return null;

  const window = req<number>(tuning, 'forms.recentWindow');
  const penalty = req<number>(tuning, 'forms.noveltyPenalty');
  const recent = entity.recentForms.slice(-window);
  const picked = weightedPick(
    cats.map((c) => ({ c, w: c.weight * Math.pow(penalty, recent.filter((r) => r === c.name).length) })),
    (x) => x.w,
    rng,
  )?.c;
  if (!picked) return null;

  const lengthTier =
    weightedPick(
      Object.entries(picked.length).map(([tier, w]) => ({ tier, w })),
      (x) => x.w,
      rng,
    )?.tier ?? '短段';

  let mediaCount = 0;
  if (rng() < picked.mediaProb) {
    const [lo, hi] = picked.mediaCount;
    mediaCount = Math.max(1, lo + Math.floor(rng() * Math.max(1, hi - lo + 1)));
  }
  return { category: picked.name, desc: picked.desc, lengthTier, mediaCount, ...(mediaCount > 0 && picked.mediaKind === 'video' ? { mediaKind: 'video' as const } : {}) };
}

/** 发帖成功后记一笔形态使用（近期降权的数据源；随内态持久化，上限 forms.recentWindow）。 */
export function recordFormUse(entity: Entity, category: string, tuning: TuningService): void {
  const window = req<number>(tuning, 'forms.recentWindow');
  const list = entity.recentForms;
  list.push(category);
  while (list.length > window) list.shift();
}
