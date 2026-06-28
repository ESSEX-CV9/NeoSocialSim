// 搭建「ACG 社区」世界：二次元游戏社区——2 coser + 速报/测评/大粉博主 + 各游粉丝/路人/乐子/杠精/摄影师。
// 核心号（coser/博主）走 pure_llm（LLM agent 自主决定发帖/互动、退出确定性互动层）+ degradePolicy=silent
// （不接受降级：LLM 不可用即静默不发，绝不出确定性兜底 OOC）；氛围号 pure_sim 提供撕逼底噪与观众。
// 真名二游 IP（原神/蔚蓝档案/明日方舟/鸣潮）。NPC 照真实顶级 coser/博主的实际运营建模，非小说人物。
// 用 node 直接跑（中文走 node 原生 UTF-8，避开 tsx 预扫描坑）。需先起 dev:server。
//   node scripts/acg-x-world.mjs
import { writeFileSync, mkdirSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:3000';
const AK = 'dev-admin-key';
const WORLD = 'acg-x';
const ROOT = process.cwd();

async function api(method, p, body) {
  const headers = { Authorization: `Bearer ${AK}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await res.text();
  let d = null;
  try { d = t ? JSON.parse(t) : null; } catch { d = t; }
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${String(t).slice(0, 200)}`);
  return d;
}

// 撕逼倾向简写。
const W = { 挑衅: 0.9, 贬低: 0.9 };

// 演员表。drivingMode：half_llm=核心号（LLM 写文案）/ pure_sim=氛围号（池组装）/ ambient=纯水号。
// poolAffinities 的键 = 场景作品（原神/蔚蓝档案/明日方舟/鸣潮/coser）或模式（正常讨论/吹捧/贬低/挑衅/灌水）。
const CAST = [
  // ── 核心 5（pure_llm + silent：不接受降级）──
  { handle: 'nekoshio_cos', displayName: '猫汐Neko｜约稿中', drivingMode: 'pure_llm', degradePolicy: 'silent', postingArchetype: 'kol',
    alignment: { lawfulness: 40, morality: 20 }, personaOverrides: { egoSize: 70, slangDensity: 0.35 },
    interests: ['coser', '原神', '漫展'], factions: ['二次元', 'coser', '原神'], chronotype: 'night',
    poolAffinities: { coser: 1, 原神: 0.3, 正常讨论: 1, 吹捧: 0.4, 灌水: 0.1 } },
  { handle: 'qiyu_hatsu', displayName: '七雨发电中⚡', drivingMode: 'pure_llm', degradePolicy: 'silent', postingArchetype: 'active',
    alignment: { lawfulness: -30, morality: 40 }, personaOverrides: { egoSize: 52, slangDensity: 0.7 },
    interests: ['coser', '蔚蓝档案', '同人'], factions: ['二次元', 'coser', '蔚蓝档案'], chronotype: 'night',
    poolAffinities: { coser: 1, 蔚蓝档案: 0.3, 正常讨论: 1, 灌水: 0.2 } },
  { handle: 'acg_zaobao', displayName: 'ACG速报站', drivingMode: 'pure_llm', degradePolicy: 'silent', postingArchetype: 'kol',
    alignment: { lawfulness: 55, morality: 10 }, personaOverrides: { egoSize: 58, slangDensity: 0.2 },
    interests: ['速报', '二游', '版本'], factions: ['二次元', '速报'], chronotype: 'balanced',
    poolAffinities: { 原神: 0.5, 蔚蓝档案: 0.5, 明日方舟: 0.5, 鸣潮: 0.5, 正常讨论: 1, 灌水: 0.1 } },
  { handle: 'pingce_jun', displayName: '测评君不恰饭（恰）', drivingMode: 'pure_llm', degradePolicy: 'silent', postingArchetype: 'active',
    alignment: { lawfulness: -25, morality: -30 }, personaOverrides: { egoSize: 66, slangDensity: 0.6 },
    interests: ['测评', '强度', '明日方舟'], factions: ['二次元', '测评', '明日方舟'], chronotype: 'balanced',
    poolAffinities: { 原神: 0.7, 明日方舟: 0.4, 贬低: 1, 挑衅: 0.9, 正常讨论: 0.5 } },
  { handle: 'tivat_daily', displayName: '提瓦特日报', drivingMode: 'pure_llm', degradePolicy: 'silent', postingArchetype: 'kol',
    alignment: { lawfulness: 40, morality: 30 }, personaOverrides: { egoSize: 64, slangDensity: 0.4 },
    interests: ['原神', '攻略', '同人'], factions: ['二次元', '原神', '同人'], chronotype: 'balanced',
    poolAffinities: { 原神: 1, 吹捧: 0.9, 正常讨论: 1, 挑衅: 0.7, 贬低: 0.5 } },

  // ── 氛围 ~10（pure_sim/ambient）──
  { handle: 'paimon_fan', displayName: '派蒙的应急食品', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: 20, morality: 30 }, interests: ['原神'], factions: ['二次元', '原神'], chronotype: 'balanced',
    poolAffinities: { 原神: 1, 正常讨论: 0.9, 吹捧: 0.7, 灌水: 0.2, 挑衅: 0.5, 贬低: 0.4 } },
  { handle: 'sumeru_aki', displayName: '须弥的秋', drivingMode: 'pure_sim', postingArchetype: 'active',
    alignment: { lawfulness: -45, morality: -10 }, personaOverrides: { egoSize: 60 }, interests: ['原神'], factions: ['二次元', '原神'], chronotype: 'night',
    poolAffinities: { 原神: 1, 正常讨论: 0.6, 吹捧: 0.5, ...W } },
  { handle: 'rhodes_op', displayName: '罗德岛打工人', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: 30, morality: 15 }, interests: ['明日方舟'], factions: ['二次元', '明日方舟'], chronotype: 'balanced',
    poolAffinities: { 明日方舟: 1, 正常讨论: 0.9, 吹捧: 0.7, 挑衅: 0.5, 贬低: 0.4 } },
  { handle: 'doctor_ak', displayName: '博士又在通宵', drivingMode: 'pure_sim', postingArchetype: 'active',
    alignment: { lawfulness: -40, morality: -20 }, personaOverrides: { egoSize: 58 }, interests: ['明日方舟'], factions: ['二次元', '明日方舟'], chronotype: 'night',
    poolAffinities: { 明日方舟: 1, 正常讨论: 0.6, ...W } },
  { handle: 'sensei_ba', displayName: '老师别冲了', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: 10, morality: 45 }, interests: ['蔚蓝档案'], factions: ['二次元', '蔚蓝档案'], chronotype: 'night',
    poolAffinities: { 蔚蓝档案: 1, 正常讨论: 0.9, 吹捧: 0.8, 灌水: 0.2 } },
  { handle: 'rover_echo', displayName: '漂泊者的回声', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: -20, morality: 0 }, interests: ['鸣潮'], factions: ['二次元', '鸣潮'], chronotype: 'balanced',
    poolAffinities: { 鸣潮: 1, 正常讨论: 0.8, 吹捧: 0.7, 挑衅: 0.6, 贬低: 0.5 } },
  { handle: 'chigua_da', displayName: '吃瓜群众甲', drivingMode: 'ambient', postingArchetype: 'lurker',
    alignment: { lawfulness: -10, morality: -5 }, interests: [], factions: ['二次元', '路人'], chronotype: 'balanced',
    poolAffinities: { 灌水: 1, 正常讨论: 0.3 } },
  { handle: 'lezi_today', displayName: '今天也在乐', drivingMode: 'pure_sim', postingArchetype: 'active',
    alignment: { lawfulness: -60, morality: -15 }, personaOverrides: { egoSize: 50, slangDensity: 0.85 }, interests: ['玩梗'], factions: ['二次元', '乐子人'], chronotype: 'night',
    poolAffinities: { 灌水: 1, 挑衅: 0.5, 贬低: 0.4 } },
  { handle: 'gangjing_x', displayName: '按理来说', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: 15, morality: -45 }, personaOverrides: { egoSize: 62 }, interests: ['抬杠'], factions: ['二次元', '杠精'], chronotype: 'balanced',
    poolAffinities: { 原神: 0.4, 明日方舟: 0.4, 蔚蓝档案: 0.4, 鸣潮: 0.4, 挑衅: 1, 贬低: 1 } },
  { handle: 'coslens_studio', displayName: 'CosLens｜约拍', drivingMode: 'pure_sim', postingArchetype: 'regular',
    alignment: { lawfulness: 35, morality: 25 }, interests: ['摄影', 'coser'], factions: ['二次元', '摄影师', 'coser'], chronotype: 'night',
    poolAffinities: { coser: 0.6, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.2 } },
];

// 派系对立（世界数据）：原神当避雷针——与方舟（经典原舟）、鸣潮（诈骗派）互踩；测评号黑原神、大粉护原神在内容侧涌现。
const RIVALS = {
  原神: ['明日方舟', '鸣潮'],
  明日方舟: ['原神'],
  鸣潮: ['原神'],
};

// 复用 sim-lab 已验的新格式场景池：原神 / 明日方舟 / 鸣潮（allowedModes:[pure_sim]，half_llm 选池同样命中）。
// 蔚蓝档案池 + coser 池由脚本外的 .json 文件提供（作者侧手写，见 scene-pools/）。
const REUSE_POOLS = ['原神', '明日方舟', '鸣潮'];

async function ensureWorld() {
  try {
    await api('POST', '/api/admin/worlds', { id: WORLD, name: 'ACG 社区', locale: 'zh-CN', contentRating: 'all', clock: { scale: 5, paused: false } });
    console.log(`[setup] 创建世界 ${WORLD}`);
  } catch {
    console.log(`[setup] 世界 ${WORLD} 已存在`);
  }
  await api('POST', `/api/admin/worlds/${WORLD}/activate`);
}

async function ensureAccount(handle, displayName) {
  try {
    const u = await api('POST', '/api/admin/users', { handle, displayName });
    return u.id;
  } catch {
    const l = await api('GET', '/api/admin/users');
    const found = (l.users ?? l).find((x) => x.handle === handle);
    if (!found) throw new Error(`账号 @${handle} 建失败且未找到`);
    return found.id;
  }
}

function writeJson(p, obj) {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 2), 'utf-8'); // 无 BOM（给 Node 读）
}

async function main() {
  await ensureWorld();

  const profiles = [];
  for (const c of CAST) {
    const userId = await ensureAccount(c.handle, c.displayName);
    profiles.push({
      userId,
      handle: c.handle,
      drivingMode: c.drivingMode,
      degradePolicy: c.degradePolicy ?? 'degrade',
      alignment: c.alignment,
      ...(c.personaOverrides ? { personaOverrides: c.personaOverrides } : {}),
      interests: c.interests,
      factions: c.factions,
      chronotype: c.chronotype,
      postingArchetype: c.postingArchetype,
      poolAffinities: c.poolAffinities,
    });
    console.log(`[setup] @${c.handle}（${c.displayName}）#${userId} ${c.drivingMode}/${c.postingArchetype}`);
  }

  const worldDir = path.join(ROOT, 'data', 'worlds', WORLD);
  writeJson(path.join(worldDir, 'npc-profiles.json'), { profiles });
  writeJson(path.join(worldDir, 'rivals.json'), RIVALS);

  // 复用 sim-lab 新格式游戏场景池。
  for (const g of REUSE_POOLS) {
    const src = path.join(ROOT, 'sim-lab', 'src', 'fixtures', 'pools', 'scene', g);
    if (!existsSync(src)) { console.log(`[warn] 缺源池 ${src}，跳过`); continue; }
    const dst = path.join(worldDir, 'scene-pools', g);
    mkdirSync(dst, { recursive: true });
    for (const f of readdirSync(src)) copyFileSync(path.join(src, f), path.join(dst, f));
    console.log(`[setup] 复用场景池 ${g}（${readdirSync(src).length} 池）`);
  }

  console.log(`\n[完成] ACG 社区世界已建并激活（${profiles.length} NPC）。`);
  console.log(`  蔚蓝档案池 / coser 池 / lore / persona-overrides 由作者侧文件提供（脚本外写入）。`);
  console.log(`  跑基线：npm run sandbox:smoke -w @socialsim/simulator ${WORLD} 1500`);
  process.exit(0);
}

main().catch((e) => { console.error('搭建失败：', e); process.exit(1); });
