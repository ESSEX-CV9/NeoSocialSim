// 撤回某话题的已发内容 + 把该话题库存重新服役（测试用：召回重来看修好后的发布节奏）。
//   - world.db：删掉该话题打了戳的帖 + 它们的回复后代 + 所有引用 post_id 的子表行（点赞/转发/媒体/通知等）。
//   - npc-state.db：删该话题的 sim_post_meta / cascade_reaction；库存 un-retire（退役→在役、复用闸清零）+ 删发布进度。
//
// 前置：该世界当前**不是活动世界**（先切走释放 world.db），且模拟器已停。
// 用法：node scripts/recall-topic.mjs <worldId> <话题子串>
//   例：node scripts/recall-topic.mjs tide 约拍

import path from 'node:path';
import Database from 'better-sqlite3';

const worldId = process.argv[2];
const sub = process.argv[3];
if (!worldId || !sub) { console.error('用法：node scripts/recall-topic.mjs <worldId> <话题子串>'); process.exit(1); }

const worldDbPath = path.join('data', 'worlds', worldId, 'world.db');
const nsDbPath = path.join('data', 'worlds', worldId, 'npc-state.db');
const like = `%${sub}%`;

const ns = new Database(nsDbPath);
ns.pragma('busy_timeout = 8000');
// 1. 该话题打了戳的帖 id（sim_post_meta 在 npc-state.db）。
const tagged = ns.prepare("SELECT post_id FROM sim_post_meta WHERE topic_json LIKE ?").all(like).map((r) => String(r.post_id));
console.log(`话题「${sub}」打戳帖：${tagged.length} 条`);

const w = new Database(worldDbPath);
w.pragma('busy_timeout = 8000');
w.pragma('foreign_keys = OFF');

// 2. 闭包补上回复后代（防个别回复没打戳）：反复把 reply_to_id 落在集合里的帖并进来。
const ids = new Set(tagged.map(Number).filter((n) => Number.isFinite(n)));
for (let pass = 0; pass < 6; pass++) {
  const cur = [...ids];
  if (!cur.length) break;
  const rows = w.prepare(`SELECT id FROM posts WHERE reply_to_id IN (${cur.map(() => '?').join(',')})`).all(...cur);
  const before = ids.size;
  for (const r of rows) ids.add(Number(r.id));
  if (ids.size === before) break;
}
const idList = [...ids];
console.log(`含回复后代共 ${idList.length} 帖将删除`);

if (idList.length) {
  const placeholders = idList.map(() => '?').join(',');
  // 3. 删所有引用 post_id 的子表行（动态枚举带 post_id 列的表）。
  const tables = w.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of tables) {
    if (t === 'posts') continue;
    const cols = w.pragma(`table_info(${t})`).map((c) => c.name);
    if (cols.includes('post_id')) {
      const n = w.prepare(`DELETE FROM ${t} WHERE post_id IN (${placeholders})`).run(...idList).changes;
      if (n) console.log(`  ${t}: 删 ${n}`);
    }
  }
  // users.pinned_post_id 指向被删帖 → 置空。
  try { w.prepare(`UPDATE users SET pinned_post_id = NULL WHERE pinned_post_id IN (${placeholders})`).run(...idList); } catch { /* 无此列则忽略 */ }
  // 4. 删帖本体。
  const delN = w.prepare(`DELETE FROM posts WHERE id IN (${placeholders})`).run(...idList).changes;
  console.log(`  posts: 删 ${delN}`);
}
w.close();

// 5. npc-state.db：删该话题的 meta / 级联队列；库存 un-retire + 删发布进度。
const metaN = ns.prepare("DELETE FROM sim_post_meta WHERE topic_json LIKE ?").run(like).changes;
let cascN = 0; try { cascN = ns.prepare('DELETE FROM cascade_reaction WHERE topic LIKE ?').run(like).changes; } catch { /* 无表则忽略 */ }
const invN = ns.prepare('UPDATE inventory_item SET retired = 0, used_count = 0, last_used_at_sim = 0 WHERE topic LIKE ?').run(like).changes;
let pubN = 0; try { pubN = ns.prepare('DELETE FROM inventory_publish WHERE topic LIKE ?').run(like).changes; } catch { /* 无表则忽略 */ }
ns.close();
console.log(`  sim_post_meta 删 ${metaN} · cascade_reaction 删 ${cascN} · 库存 un-retire ${invN} · 发布进度删 ${pubN}`);
console.log('撤回 + 重新服役完成。切回该世界并重启模拟器即"召回重来"。');
