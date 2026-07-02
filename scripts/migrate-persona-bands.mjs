// 一次性迁移：PersonaBand 旧模型 → 新模型（提示词系统重做 P2）。
//  - toneTopicTaboo: string → 整段挪进 extra['语气/话题/禁忌']（不猜拆分，作者在面板里再精分 tone/topics/taboo）
//  - examples: string[] → [{ genre: '帖子', text }]
// 幂等：已是新形态的条目跳过。目标：data/global-config/persona-prompt.json + data/worlds/*/persona-overrides.json。
// 跑：node scripts/migrate-persona-bands.mjs
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [];
const globalFile = path.join(root, 'data', 'global-config', 'persona-prompt.json');
if (existsSync(globalFile)) targets.push({ file: globalFile, kind: 'config' });
const worldsDir = path.join(root, 'data', 'worlds');
if (existsSync(worldsDir)) {
  for (const w of readdirSync(worldsDir)) {
    const f = path.join(worldsDir, w, 'persona-overrides.json');
    if (existsSync(f)) targets.push({ file: f, kind: 'overrides' });
  }
}

function migrateBands(groupsHolder) {
  let changed = 0;
  for (const g of ['alignment', 'traits', 'mood']) {
    const dims = groupsHolder?.[g];
    if (!dims || typeof dims !== 'object') continue;
    for (const bands of Object.values(dims)) {
      for (const b of bands ?? []) {
        if (typeof b.toneTopicTaboo === 'string') {
          if (b.toneTopicTaboo.trim()) b.extra = { ...(b.extra ?? {}), '语气/话题/禁忌': b.toneTopicTaboo };
          delete b.toneTopicTaboo;
          changed++;
        }
        if (Array.isArray(b.examples) && b.examples.some((e) => typeof e === 'string')) {
          b.examples = b.examples.map((e) => (typeof e === 'string' ? { genre: '帖子', text: e } : e));
          changed++;
        }
      }
    }
  }
  return changed;
}

let total = 0;
for (const { file, kind } of targets) {
  const cfg = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, ''));
  let changed = 0;
  if (kind === 'config') changed = migrateBands(cfg);
  else for (const ov of Object.values(cfg)) changed += migrateBands(ov);
  if (changed > 0) {
    writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');
    console.log(`${path.relative(root, file)}: 迁移 ${changed} 处`);
    total += changed;
  } else {
    console.log(`${path.relative(root, file)}: 无需迁移`);
  }
}
console.log(`完成，共 ${total} 处。`);
