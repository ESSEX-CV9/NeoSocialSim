import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadedPools } from '../engine/pools';
import { Engine } from '../engine/engine';
import { buildContentRequest } from '../engine/agent-bridge';
import { generateContent } from './content-gen';

/**
 * Headless 验证「half_llm：状态机决定动作 → 等 LLM 文本 → 才建帖」：跑 tick，half_llm 号（数码区up）按状态机
 * 决定发帖/回复时只入队（先不建帖）；这里在 tick 之外排空队列、用 LLM 生成文本、再调 commit 建帖——
 * 等价浏览器 useEngine 的内容泵。LLM 失败时 commit 用确定性兜底（degrade）。
 * 跑法：npx tsx src/server/half-content-smoke.ts [最多生成数]
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures/pools');

function listJson(dir: string): Array<{ path: string; data: unknown }> {
  const out: Array<{ path: string; data: unknown }> = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listJson(full));
    else if (ent.name.toLowerCase().endsWith('.json'))
      out.push({ path: full.replace(/\\/g, '/'), data: JSON.parse(readFileSync(full, 'utf-8').replace(/^﻿/, '')) });
  }
  return out;
}

const engine = new Engine(buildLoadedPools(listJson(fixturesDir)));
const half = engine.world.npcs.find((n) => n.profile.drivingMode === 'half_llm');
console.log(`half_llm 号：${half?.displayName ?? '无'}（状态机决定动作，等 LLM 文本才建帖）`);

const MAX_GEN = Number(process.argv[2] ?? 3);
let gens = 0;
for (let i = 0; i < 400 && gens < MAX_GEN; i++) {
  engine.tick();
  while (engine.world.contentQueue.length > 0) {
    const item = engine.world.contentQueue.shift()!;
    const who = engine.world.npcById(item.npcId)?.displayName ?? `#${item.npcId}`;
    const req = buildContentRequest(engine.world, item.npcId, item.spec);
    const text = req ? await generateContent(req) : null;
    item.commit(text); // 此刻才建帖
    gens++;
    const tag = item.spec.kind === 'reply' ? `回复(${item.spec.intent})` : `发帖(${item.spec.scene ?? '日常'})`;
    console.log(`[t${engine.world.tick}] ${who} ${tag} ← ${text ? `LLM「${text}」` : '(LLM 失败，用确定性兜底)'}`);
  }
}

const posts = engine.world.posts.filter((p) => p.authorId === half?.profile.userId);
console.log(`\n==== ${half?.displayName} 产出 ${posts.length} 条（建帖时机 = LLM 返回后）====`);
for (const p of posts) console.log(`  [${p.shape}] ${p.text}  «${p.trace?.source}»`);
console.log(`\n完成 ${gens} 条（tick ${engine.world.tick}）。`);
