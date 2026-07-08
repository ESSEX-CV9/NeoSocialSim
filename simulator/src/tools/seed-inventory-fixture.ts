// verify-golden 专用：往某世界的 npc-state.db 预置一批库存 fixture（v2 有主：松散顶层帖绑主人 +
// 一个各楼绑说话人的打包串），让 verify-golden 能在无 LLM 的情况下确定性地验 L5 库存消费 /
// 打包发布 / 注意力配给。回复不入库存（v2 点火现写）——串回复由打包串提供。
// 预置数量刻意高于补水水位阈值，使 InventoryRefill 不触发批量（零 LLM、零花费、可复现）。
// 全 ASCII 内容，避开中文编码坑（verify 世界是一次性的，不需要拟真中文）。
//
// 用法：node --import tsx simulator/src/tools/seed-inventory-fixture.ts <worldId> <simNowMs> <owners>
//   owners = 逗号列表 userId:handle（世界里的 pure_sim 账号；松散条目在其间轮流绑主）

import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import type { NewInventoryItem } from '../state/npc-state-store.js';

const worldId = process.argv[2];
const simNow = Number(process.argv[3] ?? Date.now());
const owners = (process.argv[4] ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    const [userId, handle] = s.split(':');
    return { userId: userId!, handle: handle! };
  });
if (!worldId || !owners.length) {
  console.error('用法: seed-inventory-fixture.ts <worldId> <simNowMs> <owners=userId:handle,...>');
  process.exit(1);
}

const TOPIC = 'benchmark-leak';
const dataDir = 'data';

const tuning = new TuningService(dataDir);
tuning.load(worldId);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(worldId);

const items: NewInventoryItem[] = [];
// 松散顶层帖（standalone，主人轮流绑）——足量，让各号有货可领、且高于补水阈值不触发批量。
for (let i = 0; i < 24; i++) {
  const owner = owners[i % owners.length]!;
  items.push({
    kind: 'loose', lifespan: 'evergreen', topic: TOPIC, shape: 'standalone', stance: 'neutral',
    text: `benchmark leak take ${i}: retail unit runs hotter than the review sample, numbers dont add up`,
    language: 'en', ownerUserId: owner.userId, ownerHandle: owner.handle,
  });
}
// 一个结构化打包串（热帖 + 3 层回复，各楼生成时绑定说话人；op=楼主再发言）。
const [a, b, c] = [owners[0]!, owners[1 % owners.length]!, owners[2 % owners.length]!];
items.push({
  kind: 'package', lifespan: 'topical', topic: TOPIC, shape: 'standalone', stance: 'neutral',
  text: 'BREAKING: side-by-side shows the sent-in review unit is tuned, retail throttles 18% sooner',
  pkg: {
    text: 'BREAKING: side-by-side shows the sent-in review unit is tuned, retail throttles 18% sooner', stance: 'neutral', speaker: a.handle,
    replies: [
      { text: 'this is fraud plain and simple, they lied to every buyer', stance: 'attack', speaker: b.handle },
      { text: 'receipts attached, full log dump in the next post', stance: 'earnest', op: true },
      { text: 'lets wait for a third party to buy retail and retest before torches', stance: 'earnest', speaker: c.handle },
    ],
  },
  language: 'en', ownerUserId: a.userId, ownerHandle: a.handle,
});

const n = store.insertInventoryItems(items, simNow);
store.close();
console.log(`fixture seeded: ${n} owned inventory items for topic "${TOPIC}" into world ${worldId}`);
