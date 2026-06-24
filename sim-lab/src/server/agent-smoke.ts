import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadedPools } from '../engine/pools';
import { Engine } from '../engine/engine';
import { buildSnapshot } from '../engine/agent-bridge';
import { runAgent } from './agent-host';

/**
 * Headless 验证 agent 通道（不经浏览器）：喂池 → 跑若干 tick 攒点帖 → 给一个 NPC 搭快照 → 跑 agent → 打印步骤/动作。
 * 跑法：npx tsx src/server/agent-smoke.ts [npcUserId]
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
for (let i = 0; i < 200; i++) engine.tick(); // 攒点帖让 agent 有东西可看
const tops = engine.world.posts.filter((p) => p.shape === 'standalone').length;
console.log(`世界已有帖：${engine.world.posts.length}（顶层 ${tops}）`);

const npcId = Number(process.argv[2] ?? engine.world.npcs[0]!.profile.userId);
const snap = buildSnapshot(engine.world, npcId);
if (!snap) throw new Error('找不到该 NPC');
console.log(`让 ${snap.acting.displayName} 以 agent 行动…\n`);

const result = await runAgent(snap);
if (!result.ok) {
  console.log(`✕ 失败：${result.error}`);
  process.exit(1);
}
for (const s of result.steps) {
  if (s.role === 'assistant') console.log(`💭 ${s.content}`);
  else console.log(`🔧 ${s.toolName}(${JSON.stringify(s.toolInput)}) → ${s.content.slice(0, 160)}`);
}
console.log(`\n动作 ${result.actions.length} 个：`, JSON.stringify(result.actions, null, 2));
console.log(`tokens：${result.tokens?.input}+${result.tokens?.output}`);
