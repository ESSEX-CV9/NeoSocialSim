import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLoadedPools } from '../engine/pools';
import { Engine } from '../engine/engine';
import { buildSnapshot, applyAgentTurn } from '../engine/agent-bridge';
import { runAgent } from './agent-host';

/**
 * Headless 验证「状态机→agent 闭环」：跑 tick，核心号（pure_llm=数码区up）到点会被引擎入队，
 * 这里在 tick 之外排空队列、跑 agent、把动作应用回世界——等价浏览器 useEngine 的回合泵。
 * 跑法：npx tsx src/server/agent-fsm-smoke.ts [最多回合数]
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
const core = engine.world.npcs.find((n) => n.profile.drivingMode === 'pure_llm');
console.log(`核心号（pure_llm）：${core?.displayName ?? '无'}`);

const MAX_TURNS = Number(process.argv[2] ?? 2);
let turns = 0;
for (let i = 0; i < 400 && turns < MAX_TURNS; i++) {
  engine.tick();
  while (engine.world.agentTurnQueue.length > 0) {
    const id = engine.world.agentTurnQueue.shift()!;
    const who = engine.world.npcById(id)?.displayName ?? `#${id}`;
    const snap = buildSnapshot(engine.world, id);
    if (!snap) {
      const n = engine.world.npcById(id);
      if (n) n.agentBusy = false;
      continue;
    }
    console.log(`\n[t${engine.world.tick}] 🤖 引擎把 ${who} 入队 → 跑 agent…`);
    const r = await runAgent(snap);
    if (r.ok) {
      applyAgentTurn(engine.world, id, r.actions);
      turns++;
      console.log(`  动作 ${r.actions.length}：`, JSON.stringify(r.actions, null, 0));
    } else {
      const n = engine.world.npcById(id);
      if (n) n.agentBusy = false;
      console.log('  失败：', r.error);
    }
  }
}

const posts = engine.world.posts.filter((p) => p.authorId === core?.profile.userId);
console.log(`\n==== ${core?.displayName} 产出 ${posts.length} 条（trace.source 应为 llm）====`);
for (const p of posts) console.log(`  [${p.shape}] ${p.text}  «${p.trace?.source}»`);
console.log(`\n完成 ${turns} 个自动回合（tick ${engine.world.tick}）。`);
