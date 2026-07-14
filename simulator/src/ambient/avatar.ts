import fs from 'node:fs';
import path from 'node:path';
import type { ApiClient } from '../api-client.js';
import { logger } from '../logger.js';

/**
 * 给氛围号挂头像（用户定案）：挑一个头像搜索关键词 → 搜图 → 从结果里随机挑一张入库 → 设为头像。
 * 关键词三层（docs/m5-ambient-name-lists.md §六）：调用方显式给的（名单 avatarKeywords）
 * > 世界级 `data/worlds/<id>/identity/avatar-keywords.json` > 全局 `data/global-config/identity/avatar-keywords.json`。
 * 现造频率低，文件每次现读不缓存（存盘即生效，也不会跨世界残留）。
 * **任一步失败静默回落**（网站给新号默认哈希头像），不阻塞建号。
 */

/** 关键词文件形态：扁平数组（各语言共用），或按语言分桶 `{ "_default": [...], "en": [...] }`（缺该语言回落 _default）。 */
type AvatarKeywordsFile = string[] | Record<string, string[]>;

function toList(v: unknown): string[] {
  return Array.isArray(v) ? (v as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function readKeywordsFile(file: string, language?: string): string[] {
  let parsed: AvatarKeywordsFile;
  try {
    let text = fs.readFileSync(file, 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    parsed = JSON.parse(text) as AvatarKeywordsFile;
  } catch {
    return [];
  }
  if (Array.isArray(parsed)) return toList(parsed);
  return toList((language && parsed[language]) || parsed['_default'] || []);
}

/** 取头像关键词：世界层有词用世界层，否则全局层。 */
function loadAvatarKeywords(dataDir: string, worldId: string, language?: string): string[] {
  const world = readKeywordsFile(path.join(dataDir, 'worlds', worldId, 'identity', 'avatar-keywords.json'), language);
  if (world.length) return world;
  return readKeywordsFile(path.join(dataDir, 'global-config', 'identity', 'avatar-keywords.json'), language);
}

/**
 * 搜一张图设为该号头像；成功返回 true。失败（无关键词/搜不到/入库或设置报错）返回 false，调用方无需处理——号照样能用，只是顶默认头像。
 * `keywords` 给出即优先（名单自带关键词）；`maxTries` 为入库尝试的候选张数（个别图防盗链/失效时换下一张）。
 */
export async function assignAvatar(
  api: ApiClient,
  token: string,
  dataDir: string,
  worldId: string,
  rng: () => number,
  language?: string,
  keywords?: string[],
  maxTries = 3,
): Promise<boolean> {
  const pool = keywords?.length ? toList(keywords) : loadAvatarKeywords(dataDir, worldId, language);
  if (!pool.length) return false;
  const kw = pool[Math.floor(rng() * pool.length)]!;
  let results: Array<{ url?: string; source?: string }>;
  try {
    const r = await api.searchMedia(token, kw);
    results = (r.results ?? []) as Array<{ url?: string; source?: string }>;
  } catch (err) {
    logger.warn(`氛围号头像搜图失败（关键词「${kw}」，回落默认头像）：${String(err)}`);
    return false;
  }
  const imgs = results.filter((x) => typeof x.url === 'string' && x.url);
  if (!imgs.length) return false;
  // 随机顺序试若干张，直到有一张成功入库并设上。
  const order = [...imgs].sort(() => rng() - 0.5).slice(0, maxTries);
  for (const img of order) {
    try {
      const media = await api.mediaFromUrl(token, img.url!, img.source);
      await api.setAvatar(token, media.id);
      return true;
    } catch {
      // 换下一张
    }
  }
  return false;
}
