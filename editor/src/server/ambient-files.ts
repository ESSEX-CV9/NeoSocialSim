/**
 * 氛围人口册文件读取 + 锚点声明文件读写（docs/m5-ambient-population.md）+ 氛围号名单读写
 * （docs/m5-ambient-name-lists.md）。
 * 分工：`ambient-roster.json` 是模拟器单写的运行数据——编辑器只读它展示（改条目走模拟器控制口）；
 * `ambient-anchors.json` 与 `ambient-name-lists.json` 是作者配置——编辑器直接读写，模拟器
 * 开世界/同步锚点/现造氛围号时按它们实体化。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  AmbientActivity,
  AmbientAnchorDef,
  AmbientAnchorsFile,
  AmbientEntryView,
  AmbientNameListDef,
  AmbientNameListsFile,
  AmbientNameListsReadResponse,
  AmbientNameRow,
} from '@socialsim/shared';
import { AMBIENT_ACTIVITIES, HANDLE_REGEX, looksLikeBotHandle } from '@socialsim/shared';

function rosterPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'ambient-roster.json');
}
function anchorsPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'ambient-anchors.json');
}
function nameListsPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'ambient-name-lists.json');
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

/** 名字行清洗：d/a 必填裁空白，extra 只留字符串值。 */
function cleanNameRow(n: Record<string, unknown>): AmbientNameRow | null {
  const d = typeof n?.d === 'string' ? n.d.trim() : '';
  const a = typeof n?.a === 'string' ? n.a.trim() : '';
  if (!d || !a) return null;
  const extra: Record<string, string> = {};
  if (n.extra && typeof n.extra === 'object') {
    for (const [k, v] of Object.entries(n.extra as Record<string, unknown>)) {
      if (k.trim() && typeof v === 'string') extra[k.trim()] = v;
    }
  }
  return { d, a, ...(Object.keys(extra).length ? { extra } : {}) };
}

/** 读氛围号名单（作者配置）+ 每份名单已消耗名字数（来自名册消耗账本，运行数据）。无文件返回空。 */
export async function readAmbientNameLists(dataDir: string, worldId: string): Promise<AmbientNameListsReadResponse> {
  const parsed = await readJson<{ useGrammarFallback?: unknown; lists?: Array<Record<string, unknown>> }>(
    nameListsPath(dataDir, worldId),
    {},
  );
  const lists: AmbientNameListDef[] = [];
  for (const l of parsed.lists ?? []) {
    if (typeof l?.id !== 'string' || !l.id.trim() || typeof l.label !== 'string' || typeof l.sketchTemplate !== 'string') continue;
    lists.push({
      id: l.id.trim(),
      label: l.label,
      sketchTemplate: l.sketchTemplate,
      ...(typeof l.weight === 'number' && l.weight > 0 ? { weight: l.weight } : {}),
      ...(Array.isArray(l.factions) ? { factions: (l.factions as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) } : {}),
      ...(typeof l.language === 'string' && l.language.trim() ? { language: l.language.trim() } : {}),
      ...(typeof l.activity === 'string' && (AMBIENT_ACTIVITIES as readonly string[]).includes(l.activity)
        ? { activity: l.activity as AmbientActivity }
        : {}),
      ...(typeof l.displayNameTemplate === 'string' && l.displayNameTemplate.trim() ? { displayNameTemplate: l.displayNameTemplate } : {}),
      ...(Array.isArray(l.handleTemplates) && l.handleTemplates.length
        ? { handleTemplates: (l.handleTemplates as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) }
        : {}),
      ...(Array.isArray(l.avatarKeywords) && l.avatarKeywords.length
        ? { avatarKeywords: (l.avatarKeywords as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) }
        : {}),
      names: Array.isArray(l.names)
        ? (l.names as Array<Record<string, unknown>>).map(cleanNameRow).filter((n): n is AmbientNameRow => n !== null)
        : [],
    });
  }
  // 消耗账本在名册文件（模拟器单写）——这里只读出条数给面板显示「已登场/剩余」。
  const roster = await readJson<{ listConsumed?: Record<string, unknown> }>(rosterPath(dataDir, worldId), {});
  const consumed: Record<string, number> = {};
  for (const [k, v] of Object.entries(roster.listConsumed ?? {})) consumed[k] = Array.isArray(v) ? v.length : 0;
  return { useGrammarFallback: parsed.useGrammarFallback === true, lists, consumed };
}

/** 校验并写氛围号名单（整文件替换，无 BOM 落盘）。返回写后的读回结果。 */
export async function writeAmbientNameLists(
  dataDir: string,
  worldId: string,
  input: AmbientNameListsFile,
): Promise<AmbientNameListsReadResponse> {
  const seenIds = new Set<string>();
  const lists: AmbientNameListDef[] = [];
  for (const l of input.lists ?? []) {
    if (!l.id?.trim() || !l.label?.trim() || !l.sketchTemplate?.trim()) throw new Error('每份名单的 id/label/sketchTemplate 必填');
    const id = l.id.trim();
    if (seenIds.has(id)) throw new Error(`名单 id 重复：${id}`);
    seenIds.add(id);
    const names: AmbientNameRow[] = [];
    const seenA = new Set<string>();
    for (const n of l.names ?? []) {
      const row = cleanNameRow(n as unknown as Record<string, unknown>);
      if (!row) throw new Error(`名单「${l.label}」有名字行缺显示写法或英文拼法`);
      const key = row.a.toLowerCase();
      if (seenA.has(key)) throw new Error(`名单「${l.label}」名字重复：${row.a}`);
      seenA.add(key);
      names.push(row);
    }
    if (!names.length) throw new Error(`名单「${l.label}」名字表为空`);
    lists.push({
      id,
      label: l.label.trim(),
      sketchTemplate: l.sketchTemplate.trim(),
      ...(typeof l.weight === 'number' && l.weight > 0 ? { weight: l.weight } : {}),
      ...(l.factions?.length ? { factions: l.factions.map((f) => f.trim()).filter(Boolean) } : {}),
      ...(l.language?.trim() ? { language: l.language.trim() } : {}),
      ...(l.activity !== undefined ? { activity: l.activity } : {}),
      ...(l.displayNameTemplate?.trim() ? { displayNameTemplate: l.displayNameTemplate.trim() } : {}),
      ...(l.handleTemplates?.length ? { handleTemplates: l.handleTemplates.map((t) => t.trim()).filter(Boolean) } : {}),
      ...(l.avatarKeywords?.length ? { avatarKeywords: l.avatarKeywords.map((k) => k.trim()).filter(Boolean) } : {}),
      names,
    });
  }
  const doc: AmbientNameListsFile = {
    ...(input.useGrammarFallback === true ? { useGrammarFallback: true } : {}),
    lists,
  };
  const file = nameListsPath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(doc, null, 2), 'utf-8');
  return readAmbientNameLists(dataDir, worldId);
}
