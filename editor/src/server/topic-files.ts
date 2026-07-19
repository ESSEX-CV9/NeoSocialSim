/**
 * 话题档案文件读写（docs/m5-topic-dossier.md §三）：一个话题一个文件夹
 * `data/worlds/<id>/topics/<话题名>/`——dossier.json（资料）+ fewshot.json（话题例帖库）。
 * 编辑器是唯一写方；模拟器补水/注册表每轮现读文件夹，存盘即生效。
 */
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TopicDossier, TopicFewshotRow, TopicPin, TopicViewpoint, TopicAngle } from '@socialsim/shared';
import { INVENTORY_STANCES, type InventoryStance } from '@socialsim/shared';

export interface TopicDossierEntry {
  name: string;
  dossier: TopicDossier;
  fewshot: TopicFewshotRow[];
}

function topicsRoot(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'topics');
}

/** 话题名即文件夹名：拒绝路径穿越与非法文件名字符。 */
export function assertTopicName(name: string): string {
  const n = name.trim();
  if (!n) throw new Error('话题名不能为空');
  if (/[\\/:*?"<>|]/.test(n) || n === '.' || n === '..') throw new Error('话题名含不能作文件夹名的字符（\\ / : * ? " < > |）');
  return n;
}

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = (await readFile(file, 'utf-8')).replace(/^﻿/, '');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 列世界的全部话题档案。无 topics/ 目录返回空。 */
export async function listTopicDossiers(dataDir: string, worldId: string): Promise<TopicDossierEntry[]> {
  const root = topicsRoot(dataDir, worldId);
  let dirs: string[];
  try {
    dirs = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  const out: TopicDossierEntry[] = [];
  for (const name of dirs) {
    const dossier = await readJson<TopicDossier | null>(join(root, name, 'dossier.json'), null);
    if (!dossier || typeof dossier !== 'object') continue;
    const fewshot = await readJson<TopicFewshotRow[]>(join(root, name, 'fewshot.json'), []);
    out.push({ name, dossier, fewshot: Array.isArray(fewshot) ? fewshot : [] });
  }
  return out;
}

const isStance = (v: unknown): v is InventoryStance => typeof v === 'string' && (INVENTORY_STANCES as readonly string[]).includes(v);

/** 校验并规范化档案（丢空条目、态度词过闭集、指定的看法名必须存在于本档案）。 */
function normalizeDossier(raw: TopicDossier): TopicDossier {
  if (raw.lifespan !== 'evergreen' && raw.lifespan !== 'topical') throw new Error('lifespan 须为 evergreen 或 topical');
  const angles: TopicAngle[] = (raw.angles ?? [])
    .filter((a) => a?.name?.trim() && a.desc?.trim())
    .map((a) => ({ name: a.name.trim(), desc: a.desc.trim(), ...(typeof a.weight === 'number' && a.weight > 0 ? { weight: a.weight } : {}) }));
  const viewpoints: TopicViewpoint[] = (raw.viewpoints ?? [])
    .filter((v) => v?.name?.trim() && v.desc?.trim())
    .map((v) => {
      const stances = (v.stances ?? []).filter(isStance);
      if (!stances.length) throw new Error(`看法「${v.name}」至少要勾一个允许的态度`);
      return { name: v.name.trim(), desc: v.desc.trim(), stances, ...(typeof v.weight === 'number' && v.weight > 0 ? { weight: v.weight } : {}) };
    });
  const vpNames = new Set(viewpoints.map((v) => v.name));
  const pins: TopicPin[] = (raw.pins ?? [])
    .filter((p) => p?.handle?.trim())
    .map((p) => {
      const viewpoint = p.viewpoint === null ? null : p.viewpoint?.trim() || null;
      return { handle: p.handle.trim().replace(/^@/, ''), viewpoint };
    })
    // 自愈：指向已被删（desc 清空即剔除）的看法的 pin 直接丢弃，不阻断保存；保留其它有效 pin。
    .filter((p) => p.viewpoint === null || vpNames.has(p.viewpoint));
  const seen = new Set<string>();
  for (const p of pins) {
    const k = p.handle.toLowerCase();
    if (seen.has(k)) throw new Error(`指定名单里 @${p.handle} 重复`);
    seen.add(k);
  }
  return {
    lifespan: raw.lifespan,
    ...(raw.background?.trim() ? { background: raw.background.trim() } : {}),
    ...(angles.length ? { angles } : {}),
    ...(viewpoints.length ? { viewpoints } : {}),
    ...(raw.voice?.trim() ? { voice: raw.voice.trim() } : {}),
    ...(raw.audience?.length ? { audience: raw.audience.map((s) => s.trim()).filter(Boolean) } : {}),
    ...(raw.keywords?.length ? { keywords: raw.keywords.map((s) => s.trim()).filter(Boolean) } : {}),
    ...(raw.language?.trim() ? { language: raw.language.trim() } : {}),
    ...(typeof raw.watermark?.standalone === 'number' ? { watermark: { standalone: raw.watermark.standalone } } : {}),
    ...(pins.length ? { pins } : {}),
  };
}

/** 写一个话题档案（dossier + fewshot 两文件，无 BOM）。返回写后的读回结果。 */
export async function writeTopicDossier(
  dataDir: string,
  worldId: string,
  name: string,
  dossier: TopicDossier,
  fewshot: TopicFewshotRow[],
): Promise<TopicDossierEntry> {
  const n = assertTopicName(name);
  const normalized = normalizeDossier(dossier);
  const rows = (fewshot ?? [])
    .filter((r) => r?.group?.trim() && Array.isArray(r.examples))
    .map((r) => ({ group: r.group.trim(), examples: r.examples.map((e) => String(e).trim()).filter(Boolean) }))
    .filter((r) => r.examples.length);
  const dir = join(topicsRoot(dataDir, worldId), n);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'dossier.json'), JSON.stringify(normalized, null, 2), 'utf-8');
  await writeFile(join(dir, 'fewshot.json'), JSON.stringify(rows, null, 2), 'utf-8');
  return { name: n, dossier: normalized, fewshot: rows };
}

/** 删一个话题档案（整个文件夹）。 */
export async function deleteTopicDossier(dataDir: string, worldId: string, name: string): Promise<void> {
  const n = assertTopicName(name);
  await rm(join(topicsRoot(dataDir, worldId), n), { recursive: true, force: true });
}
