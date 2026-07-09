import fs from 'node:fs';
import path from 'node:path';
import type { TopicDossier, TopicFewshotRow } from '@socialsim/shared';

/**
 * 话题档案文件读取（docs/m5-topic-dossier.md §三）：扫描世界的话题文件夹
 * `data/worlds/<id>/topics/<话题名>/`——文件夹名即话题名，内含 dossier.json（+ 可选 fewshot.json）。
 * 长期话题只有文件夹；一时话题的档案按标题与 world.db topics 行关联（关联在消费方做）。
 * 读坏一个文件夹跳过该话题不炸整体（作者手改出错时其余话题照常）。
 */

export interface LoadedTopicDossier {
  /** 话题名 = 文件夹名。 */
  name: string;
  dossier: TopicDossier;
  fewshot: TopicFewshotRow[];
}

function readJson<T>(file: string): T | null {
  try {
    let text = fs.readFileSync(file, 'utf-8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // UTF-8 BOM 容错
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** 读世界的全部话题档案；无 topics/ 目录 = 该世界不用话题档案，返回空。 */
export function loadTopicDossiers(dataDir: string, worldId: string): LoadedTopicDossier[] {
  const root = path.join(dataDir, 'worlds', worldId, 'topics');
  let dirs: string[];
  try {
    dirs = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const out: LoadedTopicDossier[] = [];
  for (const name of dirs) {
    const dossier = readJson<TopicDossier>(path.join(root, name, 'dossier.json'));
    if (!dossier || typeof dossier !== 'object') continue;
    const fewshot = readJson<TopicFewshotRow[]>(path.join(root, name, 'fewshot.json'));
    out.push({ name, dossier, fewshot: Array.isArray(fewshot) ? fewshot : [] });
  }
  return out;
}
