import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadedPools } from './pools';
import { Engine } from './engine';
import { getOr } from './tuning';
import { refillTick } from './systems/refill-system';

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

// LLM 成品帖：开跑前预热补一轮（让早期发帖就能用上 LLM 帖），跑动中每 refillEvery tick 补一次。
const refillEvery = getOr<number>('llm.refillEveryTicks', 30);
console.log('LLM 预热补水…');
await refillTick(engine.world, (l) => console.log(l));
console.log(`缓冲池预热余量：${JSON.stringify(engine.world.buffer.levels())}`);

let beefs = 0;
let wins = 0;
let losses = 0;
let deadPosts = 0;
// 追踪每个 NPC 全程的情绪幅度，证明 valence/confidence 真的在动（终态会衰减回基线，看不出）。
const moodRange = new Map<number, { vMin: number; vMax: number; cMin: number; cMax: number }>();
for (const n of engine.world.npcs) {
  moodRange.set(n.profile.userId, { vMin: 0, vMax: 0, cMin: 999, cMax: -999 });
}

let likes = 0;
// 动作集中度：一个 NPC 在单 tick 里做 >1 件可见动作（赞/回复/发帖）的次数 + 单 tick 最多点赞数。
let multiActionTicks = 0;
let maxLikesOneNpcOneTick = 0;

for (let i = 0; i < TICKS; i++) {
  if (i > 0 && i % refillEvery === 0) await refillTick(engine.world, (l) => console.log(l));
  const snap = engine.tick();
  for (const n of engine.world.npcs) {
    const r = moodRange.get(n.profile.userId)!;
    r.vMin = Math.min(r.vMin, n.mood.valence);
    r.vMax = Math.max(r.vMax, n.mood.valence);
    r.cMin = Math.min(r.cMin, n.mood.confidence);
    r.cMax = Math.max(r.cMax, n.mood.confidence);
  }
  const perNpc = new Map<string, { likes: number; total: number }>();
  for (const line of snap.log) {
    if (line.includes('没人理')) deadPosts++;
    if (line.includes('进入对线')) beefs++;
    if (line.includes('撕赢')) wins++;
    if (line.includes('撕输')) losses++;
    let kind: 'like' | 'act' | '' = '';
    if (line.startsWith('👍')) { likes++; kind = 'like'; }
    else if (/💬|📝/.test(line)) kind = 'act';
    if (kind) {
      const who = line.split(' ')[1] ?? '?';
      const e = perNpc.get(who) ?? { likes: 0, total: 0 };
      if (kind === 'like') e.likes++;
      e.total++;
      perNpc.set(who, e);
    }
    // 只打印「有意思」的行，水帖/点赞太多省略
    if (/发帖|回复|对线|撕赢|撕输/.test(line)) {
      console.log(`[t${snap.tick}] ${line}`);
    }
  }
  for (const [, e] of perNpc) {
    if (e.total > 1) multiActionTicks++;
    maxLikesOneNpcOneTick = Math.max(maxLikesOneNpcOneTick, e.likes);
  }
}

const w = engine.world;
const tops = w.posts.filter((p) => p.shape === 'standalone').length;
const replyCount = w.posts.filter((p) => p.shape === 'reply').length;
const llmTops = w.posts.filter((p) => p.shape === 'standalone' && p.trace?.source === 'llm').length;
console.log('\n==== 终态 ====');
console.log(`tick ${w.tick}（≈ ${(w.tick / 60).toFixed(1)} 模拟小时）· 帖子 ${w.posts.length}（顶层 ${tops} / 回复 ${replyCount}）`);
console.log(`顶层帖来源：LLM 成品帖 ${llmTops} / 模板兜底 ${tops - llmTops} · 缓冲池余量 ${JSON.stringify(w.buffer.levels())}`);
console.log(`对线发生 ${beefs} 次 · 撕赢 ${wins} · 撕输 ${losses} · 死帖 ${deadPosts}`);

console.log('\n==== 互动配比（真实动作）====');
console.log(`顶层帖 ${tops} · 回复 ${replyCount} · 点赞 ${likes}  →  帖:回:赞 = 1 : ${(replyCount / tops || 0).toFixed(1)} : ${(likes / tops || 0).toFixed(1)}`);
console.log(`动作集中度：单 tick 单 NPC 做 >1 件事 ${multiActionTicks} 次 · 单 tick 最多点赞 ${maxLikesOneNpcOneTick} 个`);

console.log('\n==== 按发帖档位（顶层帖/号·折算每天）====');
const hours = w.tick / 60;
for (const arch of ['kol', 'active', 'regular', 'lurker'] as const) {
  const members = w.npcs.filter((n) => n.archetype === arch);
  if (!members.length) continue;
  const total = members.reduce((s, n) => s + w.posts.filter((p) => p.shape === 'standalone' && p.authorId === n.profile.userId).length, 0);
  const perDay = hours > 0 ? (total / members.length / hours) * 24 : 0;
  console.log(`  ${arch}（${members.length} 人）：共 ${total} 帖，人均 ${perDay.toFixed(1)} 帖/天`);
}
console.log('情绪幅度（全程 valence / confidence 区间，证明真的在动）：');
for (const n of w.npcs) {
  const r = moodRange.get(n.profile.userId)!;
  console.log(
    `  ${n.displayName}: valence ${r.vMin.toFixed(0)}~${r.vMax.toFixed(0)} · confidence ${r.cMin.toFixed(0)}~${r.cMax.toFixed(0)}`,
  );
}
for (const n of w.npcs) {
  const m = n.mood;
  const rels = [...n.relationships.entries()]
    .map(([id, e]) => `${w.npcById(id)?.displayName ?? id}:${e.affinity.toFixed(0)}`)
    .join(' ');
  console.log(
    `· ${n.displayName}（${n.activity.state}）valence ${m.valence.toFixed(0)} vol ${m.volatility.toFixed(0)} energy ${m.energy.toFixed(0)} | 关系 ${rels || '—'}`,
  );
}
