/**
 * 氛围人口册文件读取 + 锚点声明文件读写（docs/m5-ambient-population.md）。
 * 分工：`ambient-roster.json` 是模拟器单写的运行数据——编辑器只读它展示（改条目走模拟器控制口）；
 * `ambient-anchors.json` 是作者配置（世界该有的常驻面孔声明）——编辑器直接读写，模拟器开世界/
 * 收到「同步锚点」时按它实体化入册。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AmbientActivity, AmbientAnchorDef, AmbientAnchorsFile, AmbientEntryView } from '@socialsim/shared';
import { AMBIENT_ACTIVITIES, HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';

function rosterPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'ambient-roster.json');
}
function anchorsPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'ambient-anchors.json');
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = (await readFile(file, 'utf-8')).replace(/^﻿/, '');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 读人口册（只读展示；模拟器不在跑时看到的是上次落盘快照）。缺字段按册面缺省补齐成视图形。 */
export async function readAmbientRoster(dataDir: string, worldId: string): Promise<{ entries: AmbientEntryView[] }> {
  const parsed = await readJson<{ entries?: Array<Record<string, unknown>> }>(rosterPath(dataDir, worldId), {});
  const entries: AmbientEntryView[] = [];
  for (const e of parsed.entries ?? []) {
    if (typeof e?.userId !== 'string' || typeof e.handle !== 'string') continue;
    entries.push({
      userId: e.userId,
      handle: e.handle,
      displayName: typeof e.displayName === 'string' ? e.displayName : e.handle,
      language: typeof e.language === 'string' ? e.language : '',
      style: typeof e.style === 'string' ? e.style : '',
      ...(typeof e.sketch === 'string' && e.sketch ? { sketch: e.sketch } : {}),
      anchor: e.anchor === true,
      ...(typeof e.activity === 'string' && (AMBIENT_ACTIVITIES as readonly string[]).includes(e.activity)
        ? { activity: e.activity as AmbientActivity }
        : {}),
      usedCount: typeof e.usedCount === 'number' ? e.usedCount : 0,
      lastUsedAtSim: typeof e.lastUsedAtSim === 'number' ? e.lastUsedAtSim : 0,
      pro: Array.isArray(e.pro) ? (e.pro as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      anti: Array.isArray(e.anti) ? (e.anti as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      history: Array.isArray(e.history) ? (e.history as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    });
  }
  return { entries };
}

/** 读锚点声明（作者配置）。无文件返回空列表。 */
export async function readAmbientAnchors(dataDir: string, worldId: string): Promise<AmbientAnchorsFile> {
  const parsed = await readJson<{ anchors?: Array<Record<string, unknown>> }>(anchorsPath(dataDir, worldId), {});
  const anchors: AmbientAnchorDef[] = [];
  for (const a of parsed.anchors ?? []) {
    if (typeof a?.handle !== 'string' || typeof a.displayName !== 'string' || typeof a.sketch !== 'string') continue;
    anchors.push({
      handle: a.handle,
      displayName: a.displayName,
      sketch: a.sketch,
      ...(typeof a.language === 'string' && a.language ? { language: a.language } : {}),
      ...(typeof a.activity === 'string' && (AMBIENT_ACTIVITIES as readonly string[]).includes(a.activity)
        ? { activity: a.activity as AmbientActivity }
        : {}),
      ...(Array.isArray(a.follows) && a.follows.length
        ? { follows: (a.follows as unknown[]).filter((x): x is string => typeof x === 'string') }
        : {}),
    });
  }
  return { anchors };
}

/** 校验并写锚点声明（整文件替换，无 BOM 落盘）。返回写后的读回结果。 */
export async function writeAmbientAnchors(dataDir: string, worldId: string, anchors: AmbientAnchorDef[]): Promise<AmbientAnchorsFile> {
  const seen = new Set<string>();
  for (const a of anchors) {
    if (!a.handle?.trim() || !a.displayName?.trim() || !a.sketch?.trim()) throw new Error('每条锚点声明的 handle/displayName/sketch 必填');
    if (!HANDLE_REGEX.test(a.handle)) throw new Error(`@${a.handle} 不是合法 handle（ASCII 2–20 位）`);
    if (looksLikeBotHandle(a.handle)) throw new Error(`@${a.handle} 踩建号命名守卫（不得暴露虚拟身份）`);
    const key = a.handle.toLowerCase();
    if (seen.has(key)) throw new Error(`锚点声明 handle 重复：@${a.handle}`);
    seen.add(key);
  }
  const doc: AmbientAnchorsFile = {
    anchors: anchors.map((a) => ({
      handle: a.handle.trim(),
      displayName: a.displayName.trim(),
      sketch: a.sketch.trim(),
      ...(a.language?.trim() ? { language: a.language.trim() } : {}),
      ...(a.activity !== undefined ? { activity: a.activity } : {}),
      // 关注名单：handle 规范化（去 @、裁空白、去重、剔自己）；空数组不落盘。
      ...(Array.isArray(a.follows) && a.follows.length
        ? {
            follows: [...new Set(
              a.follows
                .filter((h): h is string => typeof h === 'string')
                .map((h) => h.trim().replace(/^@/, ''))
                .filter((h) => h && h.toLowerCase() !== a.handle.trim().toLowerCase()),
            )],
          }
        : {}),
    })),
  };
  const file = anchorsPath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2), 'utf-8');
  return readAmbientAnchors(dataDir, worldId);
}
