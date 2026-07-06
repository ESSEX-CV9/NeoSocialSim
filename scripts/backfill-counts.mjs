// 一次性回填注水（配合"重置到真实基线"后：写回只重建活跃窗口内的帖，窗口外的老帖归零后回不来，
// 看着像注水消失。此脚本按有界公式给每条顶层帖算出它这个帖龄本该有的注水量、直接写回）。
//   显示计数 = 真实互动 + 注水目标；注水目标 = 有界公式(粉丝盘子/话题热度/真实互动/帖龄，velMult 封顶)。
//   只回填驱动号(有合成粉丝盘子)的顶层帖；氛围号/无盘子号保持真实。
//
// 前置：该世界当前不是活动世界（先切走释放 world.db）、模拟器已停。
// 用法：node scripts/backfill-counts.mjs <worldId> <simTimeMs>

import path from 'node:path';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const worldId = process.argv[2];
const simTime = Number(process.argv[3]);
if (!worldId || !Number.isFinite(simTime)) { console.error('用法：node scripts/backfill-counts.mjs <worldId> <simTimeMs>'); process.exit(1); }

// tuning：世界 override 合并全局 defaults（这里只读 counts 段，够用）。
const defaults = JSON.parse(fs.readFileSync('data/global-config/defaults.json', 'utf-8')).counts;
let c = { ...defaults };
try {
  const wt = JSON.parse(fs.readFileSync(path.join('data', 'worlds', worldId, 'tuning.json'), 'utf-8'));
  if (wt.counts) c = { ...c, ...wt.counts };
} catch { /* 无世界 tuning */ }

function hashSeed(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
// 与引擎 seededRng 无需逐位一致——回填用确定性抖动即可（视觉量级不受影响）。
function jitterOf(postId) { const r = (hashSeed(postId) % 10000) / 10000; return 1 + (r * 2 - 1) * c.jitterFrac; }

function target(followers, birthSceneHeat, realLikes, realReplies, ageSimMs, postId) {
  const reach = followers * c.reachCap;
  const topicMult = 1 + birthSceneHeat * c.topicHeatWeight;
  const velMult = Math.min(c.velMultCap, 1 + realLikes * c.velPerLike + realReplies * c.velPerReply);
  const jitter = jitterOf(postId);
  const ageMin = Math.max(0, ageSimMs / 60000);
  const sat = 1 - Math.exp(-c.viewGrowthPerMin * ageMin);
  const views = Math.round(reach * topicMult * velMult * jitter * sat);
  return { views, likes: Math.round(views * c.likeRate), reposts: Math.round(views * c.repostRate) };
}

const w = new Database(path.join('data', 'worlds', worldId, 'world.db'));
w.pragma('busy_timeout = 8000');
const ns = new Database(path.join('data', 'worlds', worldId, 'npc-state.db'));
ns.pragma('busy_timeout = 8000');

const followers = Object.fromEntries(ns.prepare('SELECT user_id, synthetic_followers FROM npc_state').all().map((r) => [String(r.user_id), r.synthetic_followers]));
// 顶层帖的引擎注解（作者/出生热度/帖龄）。
const metas = ns.prepare('SELECT post_id, author_id, birth_scene_heat, created_at_sim FROM sim_post_meta WHERE root_id = post_id AND author_id IS NOT NULL').all();

const realLikesStmt = w.prepare('SELECT COUNT(*) n FROM likes WHERE post_id = ?');
const realRepliesStmt = w.prepare('SELECT COUNT(*) n FROM posts WHERE reply_to_id = ?');
const realRepostsStmt = w.prepare('SELECT COUNT(*) n FROM reposts WHERE post_id = ?');
const setWorld = w.prepare('UPDATE posts SET like_count = ?, view_count = ?, repost_count = ? WHERE id = ?');
const setInj = ns.prepare('UPDATE sim_post_meta SET injected_likes = ?, injected_views = ?, injected_reposts = ? WHERE post_id = ?');

let done = 0, skipped = 0, maxLikes = 0;
const wtx = w.transaction(() => {
  const ntx = ns.transaction(() => {
    for (const m of metas) {
      const fol = followers[String(m.author_id)];
      if (!fol) { skipped++; continue; } // 无盘子（氛围号等）→ 保持真实、不注水
      const rl = realLikesStmt.get(String(m.post_id)).n;
      const rr = realRepliesStmt.get(String(m.post_id)).n;
      const rp = realRepostsStmt.get(String(m.post_id)).n;
      const t = target(fol, m.birth_scene_heat ?? 0, rl, rr, Math.max(0, simTime - m.created_at_sim), String(m.post_id));
      setWorld.run(rl + t.likes, t.views, rp + t.reposts, m.post_id);
      setInj.run(t.likes, t.views, t.reposts, m.post_id);
      done++;
      if (rl + t.likes > maxLikes) maxLikes = rl + t.likes;
    }
  });
  ntx();
});
wtx();

w.close();
ns.close();
console.log(`回填完成：${done} 帖注水回填、${skipped} 帖(无盘子)保持真实。最高显示赞=${maxLikes}（有界，不再万亿）。`);
console.log('切回该世界并重启模拟器，写回端继续在活跃窗口内按有界公式增量维护。');
