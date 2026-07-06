// 把某世界被注水吹爆的显示计数重置回真实值（配合 velMult 封顶修复：封顶只止住未来增长，
// 已注入只增不减，故历史吹爆值需一次性归位）。之后写回端会从真实基线重新按有界公式注水。
//   - world.db：like_count=真实点赞行数、repost_count=真实转发行数、reply_count=真实回复数、view_count=0。
//   - npc-state.db：sim_post_meta 的 injected_likes/views/reposts/replies 全部清零。
//
// 前置：该世界当前不是活动世界（先切走释放 world.db）、模拟器已停。
// 用法：node scripts/reset-counts.mjs <worldId>

import path from 'node:path';
import Database from 'better-sqlite3';

const worldId = process.argv[2];
if (!worldId) { console.error('用法：node scripts/reset-counts.mjs <worldId>'); process.exit(1); }

const w = new Database(path.join('data', 'worlds', worldId, 'world.db'));
w.pragma('busy_timeout = 8000');
// 真实点赞/转发行数（注入是纯计数、无行）；真实回复数=挂在其下的帖数。
const r = w.prepare(`
  UPDATE posts SET
    like_count   = (SELECT COUNT(*) FROM likes   WHERE likes.post_id   = posts.id),
    repost_count = (SELECT COUNT(*) FROM reposts WHERE reposts.post_id = posts.id),
    reply_count  = (SELECT COUNT(*) FROM posts p2 WHERE p2.reply_to_id = posts.id),
    view_count   = 0
`).run();
console.log(`world.db：${r.changes} 帖计数重置为真实值（赞/转=真实行数、回复=真实条数、浏览=0）`);
w.close();

const ns = new Database(path.join('data', 'worlds', worldId, 'npc-state.db'));
ns.pragma('busy_timeout = 8000');
const m = ns.prepare('UPDATE sim_post_meta SET injected_likes = 0, injected_views = 0, injected_reposts = 0, injected_replies = 0').run();
console.log(`npc-state.db：${m.changes} 条 sim_post_meta 的已注入量清零`);
ns.close();
console.log('计数重置完成。切回该世界并重启模拟器，写回端会从真实基线按有界公式重新注水。');
