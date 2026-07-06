// verify-golden 专用：往某世界的 npc-state.db 预置一批库存 fixture（松散顶层/回复 + 一个打包串），
// 让 verify-golden 能在无 LLM 的情况下确定性地验 L5 库存消费 / 打包发布 / 注意力配给。
// 预置数量刻意高于补水水位阈值，使 InventoryRefill 不触发批量（零 LLM、零花费、可复现）。
// 全 ASCII 内容，避开中文编码坑（verify 世界是一次性的，不需要拟真中文）。
//
// 用法：node --import tsx simulator/src/tools/seed-inventory-fixture.ts <worldId> <simNowMs>

import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import type { NewInventoryItem } from '../state/npc-state-store.js';

const worldId = process.argv[2];
const simNow = Number(process.argv[3] ?? Date.now());
if (!worldId) { console.error('用法: seed-inventory-fixture.ts <worldId> <simNowMs>'); process.exit(1); }

const TOPIC = 'benchmark-leak';
const dataDir = 'data';

const tuning = new TuningService(dataDir);
tuning.load(worldId);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(worldId);

const items: NewInventoryItem[] = [];
// 松散顶层帖（standalone）——足量，让纯模拟号有货可领、且高于补水阈值不触发批量。
for (let i = 0; i < 24; i++) {
  items.push({ kind: 'loose', lifespan: 'evergreen', topic: TOPIC, shape: 'standalone', stance: 'neutral', text: `benchmark leak take ${i}: retail unit runs hotter than the review sample, numbers dont add up`, language: 'en' });
}
// 松散回复（reply）——供级联到点点火时领取。
const replyStances: NewInventoryItem['stance'][] = ['support', 'mock', 'attack', 'earnest', 'neutral'];
for (let i = 0; i < 24; i++) {
  items.push({ kind: 'loose', lifespan: 'evergreen', topic: TOPIC, shape: 'reply', stance: replyStances[i % replyStances.length]!, text: `reply ${i}: honestly not surprised, ask for a retail unit next time`, language: 'en' });
}
// 一个结构化打包串（热帖 + 3 层回复不同立场）——供 PackagePublisher 整串错峰发布。
items.push({
  kind: 'package', lifespan: 'topical', topic: TOPIC, shape: 'standalone', stance: 'neutral',
  text: 'BREAKING: side-by-side shows the sent-in review unit is tuned, retail throttles 18% sooner',
  pkg: {
    text: 'BREAKING: side-by-side shows the sent-in review unit is tuned, retail throttles 18% sooner', stance: 'neutral',
    replies: [
      { text: 'this is fraud plain and simple, they lied to every buyer', stance: 'attack' },
      { text: 'lol called it, brands only send golden samples', stance: 'mock' },
      { text: 'lets wait for a third party to buy retail and retest before torches', stance: 'earnest' },
    ],
  },
  language: 'en',
});

const n = store.insertInventoryItems(items, simNow);
store.close();
console.log(`fixture seeded: ${n} inventory items for topic "${TOPIC}" into world ${worldId}`);
