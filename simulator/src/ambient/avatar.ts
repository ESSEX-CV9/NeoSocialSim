import fs from 'node:fs';
import path from 'node:path';
import type { ApiClient } from '../api-client.js';
import { logger } from '../logger.js';

/**
 * 给氛围号挂头像（用户定案）：随机挑一个头像搜索关键词 → 搜图 → 从结果里随机挑一张入库 → 设为头像。
 * 比 identicon 真实、复用现成搜图管线、无新基建。**任一步失败静默回落**（网站给新号默认哈希头像），不阻塞建号。
 */

let cachedKeywords: string[] | null = null;

function loadAvatarKeywords(dataDir: string): string[] {
  if (cachedKeywords) return cachedKeywords;
  try {
    let text = fs.readFileSync(path.join(dataDir, 'global-config', 'identity', 'avatar-keywords.json'), 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const arr = JSON.parse(text) as unknown;
    cachedKeywords = Array.isArray(arr) ? (arr as string[]).filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    cachedKeywords = [];
  }
  return cachedKeywords;
}

/**
 * 搜一张图设为该号头像；成功返回 true。失败（无关键词/搜不到/入库或设置报错）返回 false，调用方无需处理——号照样能用，只是顶默认头像。
 * `maxTries` 为入库尝试的候选张数（个别图防盗链/失效时换下一张）。
 */
export async function assignAvatar(
  api: ApiClient,
  token: string,
  dataDir: string,
  rng: () => number,
  maxTries = 3,
): Promise<boolean> {
  const keywords = loadAvatarKeywords(dataDir);
  if (!keywords.length) return false;
  const kw = keywords[Math.floor(rng() * keywords.length)]!;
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
