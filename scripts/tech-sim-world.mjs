// 搭建「科技」真实世界：sim-lab 验证基线（两级「像人话」内容 + 10 NPC 本地AI↔在线AI 党争）
// 落成一个真实世界，供编辑器沙盒「加载当前世界」跑出完整基线质感。
// 用 node 直接跑（中文字符串走 node 原生 UTF-8，避开 tsx 预扫描坑）。需先起 dev:server。
//   node scripts/tech-sim-world.mjs
import { writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:3000';
const AK = 'dev-admin-key';
const WORLD = 'tech-sim';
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

const COMBAT = { 挑衅: 0.8, 贬低: 0.8 };
// 演员表（移自 sim-lab fixtures/cast.ts）：显卡圈 + 本地AI党 ↔ 在线AI党，含好战号与温和号。
const CAST = [
  { handle: 'gpu_laoge', displayName: '显卡老哥', drivingMode: 'pure_sim', postingArchetype: 'active', alignment: { lawfulness: 65, morality: 30 }, personaOverrides: { egoSize: 68 }, interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'balanced', poolAffinities: { 显卡: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT } },
  { handle: 'build_pragmatic', displayName: '务实装机党', drivingMode: 'pure_sim', postingArchetype: 'regular', alignment: { lawfulness: 45, morality: 25 }, personaOverrides: { egoSize: 46 }, interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'early', poolAffinities: { 显卡: 0.9, 正常讨论: 1, 吹捧: 0.6, 灌水: 0.1, ...COMBAT } },
  { handle: 'dengdang_pai', displayName: '等等党', drivingMode: 'pure_sim', postingArchetype: 'lurker', alignment: { lawfulness: -40, morality: -10 }, personaOverrides: { egoSize: 42 }, interests: ['显卡'], factions: ['科技', '显卡'], chronotype: 'night', poolAffinities: { 显卡: 1, 正常讨论: 0.8, 吹捧: 0.3, 灌水: 0.2, ...COMBAT } },
  { handle: 'ai_alch', displayName: 'AI炼丹师', drivingMode: 'pure_sim', postingArchetype: 'active', alignment: { lawfulness: -45, morality: 5 }, personaOverrides: { egoSize: 58 }, interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'night', poolAffinities: { 本地AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT } },
  { handle: 'opensrc_xt', displayName: '开源信徒', drivingMode: 'pure_sim', postingArchetype: 'regular', alignment: { lawfulness: -30, morality: -10 }, personaOverrides: { egoSize: 52 }, interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'balanced', poolAffinities: { 本地AI: 1, 正常讨论: 0.8, 吹捧: 0.5, 灌水: 0.1, ...COMBAT } },
  { handle: 'privacy_first', displayName: '隐私党', drivingMode: 'pure_sim', postingArchetype: 'regular', alignment: { lawfulness: 35, morality: 50 }, personaOverrides: { egoSize: 56 }, interests: ['本地AI'], factions: ['科技', '本地AI'], chronotype: 'balanced', poolAffinities: { 本地AI: 1, 正常讨论: 1, 吹捧: 0.9, 灌水: 0.1, ...COMBAT } },
  { handle: 'ai_worker', displayName: '给AI打工的', drivingMode: 'pure_sim', postingArchetype: 'regular', alignment: { lawfulness: -55, morality: -35 }, personaOverrides: { egoSize: 33 }, interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'balanced', poolAffinities: { 在线AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT } },
  { handle: 'cloud_xiang', displayName: '云端真香', drivingMode: 'pure_sim', postingArchetype: 'active', alignment: { lawfulness: -50, morality: -25 }, personaOverrides: { egoSize: 40 }, interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'night', poolAffinities: { 在线AI: 1, 正常讨论: 0.8, 吹捧: 0.6, 灌水: 0.1, ...COMBAT } },
  { handle: 'ai_pm', displayName: 'AI产品汪', drivingMode: 'pure_sim', postingArchetype: 'active', alignment: { lawfulness: 50, morality: 40 }, personaOverrides: { egoSize: 60 }, interests: ['在线AI'], factions: ['科技', '在线AI'], chronotype: 'balanced', poolAffinities: { 在线AI: 1, 正常讨论: 1, 吹捧: 0.8, 灌水: 0.1, ...COMBAT } },
  // 核心号 half_llm：第一波降级为确定性兜底，第二波 LLM 接入即自动生效。
  { handle: 'digi_up', displayName: '数码区up', drivingMode: 'half_llm', postingArchetype: 'kol', alignment: { lawfulness: 20, morality: 65 }, personaOverrides: { egoSize: 64 }, interests: ['显卡', '本地AI', '在线AI'], factions: ['科技', '显卡', '本地AI', '在线AI'], chronotype: 'balanced', poolAffinities: { 显卡: 0.6, 本地AI: 0.6, 在线AI: 0.6, 正常讨论: 1, 吹捧: 0.7, 灌水: 0.1, ...COMBAT } },
];

// 派系对立（世界数据）：本地部署党 ↔ 云端在线党。
const RIVALS = { 本地AI: ['在线AI'], 在线AI: ['本地AI'] };

async function ensureWorld() {
  try {
    await api('POST', '/api/admin/worlds', { id: WORLD, name: '科技模拟', locale: 'zh-CN', contentRating: 'all', clock: { scale: 5, paused: false } });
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

  // 建 10 个 is_bot 账号，拿真实 userId。
  const profiles = [];
  for (const c of CAST) {
    const userId = await ensureAccount(c.handle, c.displayName);
    profiles.push({
      userId,
      handle: c.handle,
      drivingMode: c.drivingMode,
      degradePolicy: 'degrade',
      alignment: c.alignment,
      personaOverrides: c.personaOverrides,
      interests: c.interests,
      factions: c.factions,
      chronotype: c.chronotype,
      postingArchetype: c.postingArchetype,
      poolAffinities: c.poolAffinities,
    });
    console.log(`[setup] @${c.handle}（${c.displayName}）#${userId} ${c.drivingMode}/${c.postingArchetype}`);
  }

  const worldDir = path.join(ROOT, 'data', 'worlds', WORLD);
  // 档案文件（文件为准、DB 为副本）：直接写，含 postingArchetype 等全字段。
  writeJson(path.join(worldDir, 'npc-profiles.json'), { profiles });
  // 派系对立。
  writeJson(path.join(worldDir, 'rivals.json'), RIVALS);
  // 科技场景池（两级机制内容）：从 sim-lab fixtures 拷入世界 scene-pools。
  const srcPool = path.join(ROOT, 'sim-lab', 'src', 'fixtures', 'pools', 'scene', '科技');
  const dstPool = path.join(worldDir, 'scene-pools', '科技');
  mkdirSync(dstPool, { recursive: true });
  for (const f of readdirSync(srcPool)) copyFileSync(path.join(srcPool, f), path.join(dstPool, f));
  console.log(`[setup] 写 npc-profiles.json / rivals.json / scene-pools/科技（${readdirSync(srcPool).length} 池）`);

  console.log(`\n[完成] 科技世界已建并激活。编辑器沙盒「加载当前世界」即可跑基线；或：`);
  console.log(`  npm run sandbox:smoke -w @socialsim/simulator ${WORLD} 1500`);
  process.exit(0);
}

main().catch((e) => { console.error('搭建失败：', e); process.exit(1); });
