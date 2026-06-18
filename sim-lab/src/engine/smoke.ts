import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadedPools } from './pools';
import { Engine } from './engine';

/**
 * Headless 冒烟：用 node fs 喂内容池（绕开 Vite glob），跑若干 tick，打印事件流与终态。
 * 跑法：npm run smoke -w @socialsim/sim-lab。用来在接 UI 前验证状态机逻辑确实跑得通。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(here, '../fixtures/pools');

function listJson(dir: string): Array<{ path: string; data: unknown }> {
  const out: Array<{ path: string; data: unknown }> = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...listJson(full));
    } else if (ent.name.toLowerCase().endsWith('.json')) {
      const raw = readFileSync(full, 'utf-8').replace(/^﻿/, '');
      // 统一用正斜杠，使 path.includes('/components/') 在 Windows 也成立。
      out.push({ path: full.replace(/\\/g, '/'), data: JSON.parse(raw) });
    }
  }
  return out;
}

const pools = buildLoadedPools(listJson(fixturesDir));
console.log(
  `内容池加载：组件 ${Object.keys(pools.components).length} / 语法 ${Object.keys(pools.grammars).length} / 池 ${pools.pools.length}（含 reply 孪生）`,
);

const engine = new Engine(pools);
const TICKS = Number(process.argv[2] ?? 500);
let beefs = 0;
let wins = 0;
let losses = 0;

for (let i = 0; i < TICKS; i++) {
  const snap = engine.tick();
  for (const line of snap.log) {
    if (line.includes('进入对线')) beefs++;
    if (line.includes('撕赢')) wins++;
    if (line.includes('撕输')) losses++;
    // 只打印「有意思」的行，水帖/点赞太多省略
    if (/发帖|回复|对线|撕赢|撕输/.test(line)) {
      console.log(`[t${snap.tick}] ${line}`);
    }
  }
}

const w = engine.world;
console.log('\n==== 终态 ====');
console.log(`tick ${w.tick} · 帖子 ${w.posts.length}（顶层 ${w.posts.filter((p) => p.shape === 'standalone').length} / 回复 ${w.posts.filter((p) => p.shape === 'reply').length}）`);
console.log(`对线发生 ${beefs} 次 · 撕赢 ${wins} · 撕输 ${losses}`);
for (const n of w.npcs) {
  const m = n.mood;
  const rels = [...n.relationships.entries()]
    .map(([id, e]) => `${w.npcById(id)?.displayName ?? id}:${e.affinity.toFixed(0)}`)
    .join(' ');
  console.log(
    `· ${n.displayName}（${n.activity.state}）valence ${m.valence.toFixed(0)} vol ${m.volatility.toFixed(0)} energy ${m.energy.toFixed(0)} | 关系 ${rels || '—'}`,
  );
}
