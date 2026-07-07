/**
 * NPC 的 RP 资料层文件读写（编辑器后端直读写世界文件夹，不经社交站、不经模拟器）。
 * 一 NPC 一文件夹：data/worlds/<id>/npcs/<handle>/
 *   character.yaml  人设（字段分明的结构化 YAML：外在/内在/风格/cos 谱系/说话风格/配图指引/习惯/关系…）
 *   fewshot.yaml    示例帖（按体裁的原声范例列表，单独成文件、不混进人设）
 *   macros.json     作者自定义宏 {{key}}→值（在两个 yaml 里引用，改一处全联动）
 * 文件**只含角色内容、零元注释**（元注释对 LLM 有害）；作者说明放编辑器界面。后端只读写原文，解析在 renderer/模拟器。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import type { BandExampleGenre, NpcFewshotRow } from '@socialsim/shared';

/** 可编辑的 NPC 文档白名单：doc key → 文件名（挡任意文件名注入）。结构化 YAML（字段分明、LLM 好读）。
 *  lifeline = 生活线作者基线（初始生活线 + 剧情引导；运行态在 npc-state.db、不在此文件）。 */
const DOCS = { character: 'character.yaml', fewshot: 'fewshot.yaml', lifeline: 'lifeline.yaml' } as const;
export type NpcDocKey = keyof typeof DOCS;

export function isNpcDoc(doc: string): doc is NpcDocKey {
  return doc in DOCS;
}

/** handle 安全校验：仅字母数字下划线，挡路径穿越。 */
function safeHandle(handle: string): string {
  if (!/^[A-Za-z0-9_]{1,40}$/.test(handle)) throw new Error(`非法 handle：${handle}`);
  return handle;
}

function npcDir(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'npcs', safeHandle(handle));
}

/** 读某 NPC 的某 RP 文档；文件不存在返回空串（前端给模板起点）。 */
export async function readNpcDoc(dataDir: string, worldId: string, handle: string, doc: NpcDocKey): Promise<string> {
  try {
    return (await readFile(join(npcDir(dataDir, worldId, handle), DOCS[doc]), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return '';
    throw err;
  }
}

/** 写某 NPC 的某 RP 文档（无 BOM，自动建父目录）。 */
export async function writeNpcDoc(
  dataDir: string,
  worldId: string,
  handle: string,
  doc: NpcDocKey,
  content: string,
): Promise<void> {
  const file = join(npcDir(dataDir, worldId, handle), DOCS[doc]);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, 'utf-8');
}

const GENRES: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];
function asGenre(v: unknown): BandExampleGenre {
  return typeof v === 'string' && (GENRES as string[]).includes(v) ? (v as BandExampleGenre) : '帖子';
}

/**
 * 读某 NPC 的例帖库为结构化行（设计 m5-agent-prompt-defaults §3.1）：
 * fewshot.json 优先；缺失则解析旧 fewshot.yaml（ctx→scene 映射）——面板存盘写 json 即完成迁移。
 * 文件缺失/损坏返回空列表。
 */
export async function readNpcFewshot(dataDir: string, worldId: string, handle: string): Promise<NpcFewshotRow[]> {
  const dir = npcDir(dataDir, worldId, handle);
  try {
    const raw = (await readFile(join(dir, 'fewshot.json'), 'utf-8')).replace(/^﻿/, '');
    const parsed = JSON.parse(raw) as NpcFewshotRow[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && Array.isArray(r.examples))
      .map((r) => ({ ...r, genre: asGenre(r.genre), examples: r.examples.map(String) }));
  } catch {
    /* json 缺失/损坏 → 试旧 yaml */
  }
  try {
    const raw = (await readFile(join(dir, 'fewshot.yaml'), 'utf-8')).replace(/^﻿/, '');
    const parsed = yaml.load(raw) as Array<{ genre?: unknown; ctx?: unknown; examples?: unknown }> | undefined;
    if (!Array.isArray(parsed)) return [];
    const rows: NpcFewshotRow[] = [];
    for (const row of parsed) {
      if (!row) continue;
      const examples = Array.isArray(row.examples) ? row.examples.map(String).filter((e) => e.trim()) : [];
      if (!examples.length) continue;
      const scene = typeof row.ctx === 'string' && row.ctx.trim() ? row.ctx.trim() : undefined;
      rows.push({ genre: asGenre(row.genre), ...(scene ? { scene } : {}), examples });
    }
    return rows;
  } catch {
    return [];
  }
}

/** 写某 NPC 的例帖库（fewshot.json，无 BOM；旧 yaml 保留不再被读）。 */
export async function writeNpcFewshot(dataDir: string, worldId: string, handle: string, rows: NpcFewshotRow[]): Promise<void> {
  const file = join(npcDir(dataDir, worldId, handle), 'fewshot.json');
  await mkdir(dirname(file), { recursive: true });
  const clean = rows
    .filter((r) => r && Array.isArray(r.examples))
    .map((r) => ({
      genre: asGenre(r.genre),
      ...(typeof r.scene === 'string' && r.scene.trim() ? { scene: r.scene.trim() } : {}),
      examples: r.examples.map(String).filter((e) => e.trim()),
      ...(typeof r.language === 'string' && r.language.trim() ? { language: r.language.trim() } : {}),
    }))
    .filter((r) => r.examples.length);
  await writeFile(file, JSON.stringify(clean, null, 2), 'utf-8');
}

/** 读某 NPC 的自定义宏表（key→值）；文件缺失/损坏返回空表。 */
export async function readNpcMacros(dataDir: string, worldId: string, handle: string): Promise<Record<string, string>> {
  try {
    const raw = (await readFile(join(npcDir(dataDir, worldId, handle), 'macros.json'), 'utf-8')).replace(/^﻿/, '');
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** 写某 NPC 的自定义宏表（无 BOM）。 */
export async function writeNpcMacros(
  dataDir: string,
  worldId: string,
  handle: string,
  macros: Record<string, string>,
): Promise<void> {
  const file = join(npcDir(dataDir, worldId, handle), 'macros.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(macros, null, 2), 'utf-8');
}
