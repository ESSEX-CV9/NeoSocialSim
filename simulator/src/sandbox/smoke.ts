/**
 * 沙盒 headless 冒烟：用真实世界文件夹（npc-profiles / 内容池 / tuning / rivals）跑若干 tick，
 * 打印事件流尾部 + 终态统计，验证移植后的状态机引擎在 simulator 里跑得通、像论坛。
 * 跑法：`npm run sandbox:smoke -w @socialsim/simulator [worldId] [ticks]`（默认 demo / 600 tick）。
 * 纯内存、不连社交站、不碰 world.db。
 */
import { loadConfig } from '../config.js';
import { SandboxRunner } from './runner.js';

const worldId = process.argv[2] ?? 'demo';
const ticks = Number(process.argv[3] ?? 600);

const { dataDir } = loadConfig();
const runner = new SandboxRunner(dataDir);
runner.loadWorld(worldId, 'fresh');
runner.stepN(ticks);
const snap = runner.snapshot();

if (!snap.loaded) {
  console.log(`[smoke] 世界 ${worldId} 未能加载（npc-profiles.json 缺失？）`);
  process.exit(1);
}

const tops = snap.posts.filter((p) => p.shape === 'standalone');
const replies = snap.posts.filter((p) => p.shape === 'reply');

console.log(`\n===== 沙盒冒烟：world=${worldId} ticks=${ticks} =====`);
console.log(`NPC: ${snap.npcs.length}  顶层帖: ${tops.length}  回复: ${replies.length}  simTime: ${Math.round(snap.simTime / 3600000)}h`);

console.log(`\n--- NPC 终态 ---`);
for (const n of snap.npcs) {
  const rels = n.relationships.slice(0, 2).map((e) => `${e.otherId}:${e.affinity}`).join(' ');
  console.log(
    `@${n.handle.padEnd(16)} ${n.activity.state.padEnd(9)} ` +
      `精力${String(n.mood.energy).padStart(3)} 心情${String(n.mood.valence).padStart(4)} 自信${String(n.mood.confidence).padStart(3)} ` +
      `粉${String(n.followers).padStart(6)} 关系[${rels}]`,
  );
}

console.log(`\n--- 事件流（尾部 30 行）---`);
for (const line of snap.log.slice(-30)) console.log(line);
console.log('');
