import path from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { AmbientRoster } from './ambient-roster.js';
import type { ApiClient } from '../api-client.js';
import type { AmbientRosterFile } from './types.js';

/**
 * 氛围人口册冒烟（v2 切片 A，设计 docs/m5-ambient-population.md；自带 fixture 现写现清）：
 *  A 旧名册迁移——缺 sketch/anchor/history 的老条目按默认读出（anchor=false、history=[]），不写兼容垫；
 *  B 锚点声明同步——新声明建号入册（anchor=true、style='anchor'、sketch 落位）、已有条目回灌、
 *    不合建号规范的声明跳过、重复同步幂等；
 *  C 低曝光优先——lease 挑 usedCount 最低者，同曝光挑最久没露脸者；
 *  D 锚点冷却放宽——同样刚露过脸，长尾被冷却挡住、锚点仍可上（anchorReuseIntervalSimMin）；
 *  E 发言摘录——recordPublished 截取 historyExcerptChars、滚动封顶 historyCap、非册内账号静默忽略；
 *  F 编辑器改条目——updateEntry 改 sketch/activity、清空语义、立即落盘可重读；
 *  G 现造兜底——全员冷却时 mint 新号入册并可用。
 * 跑：npm run smoke:roster -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

class FakeApi {
  nextId = 900;
  created: string[] = [];
  adminLoginAs(_t: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    return Promise.resolve({ token: `tok-${userId}`, userId, handle: 'x', displayName: 'x' });
  }
  adminCreateUser(_t: string, body: { handle: string; displayName: string }): Promise<{ id: number }> {
    this.created.push(body.handle);
    return Promise.resolve({ id: this.nextId++ });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'roster-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

// 旧格式名册（无 sketch/anchor/history 的 L5-3b 条目）+ 一条已有 handle 供锚点回灌。
const legacyRoster = {
  entries: [
    { userId: '11', handle: 'yuki_daily', displayName: '雪见日常', language: 'zh', style: '中文梗名', usedCount: 2, lastUsedAtSim: 0, pro: [], anti: [] },
    { userId: '12', handle: 'mono_box', displayName: '杂物箱', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [] },
    { userId: '13', handle: 'late_owl', displayName: '晚睡协会', language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [] },
    { userId: '14', handle: 'harbor_news', displayName: '港区晚报', language: 'zh', style: '中文梗名', usedCount: 5, lastUsedAtSim: 0, pro: [], anti: [] },
  ],
};
writeFileSync(path.join(worldDir, 'ambient-roster.json'), JSON.stringify(legacyRoster), 'utf-8');
writeFileSync(path.join(worldDir, 'ambient-anchors.json'), JSON.stringify({
  anchors: [
    { handle: 'harbor_news', displayName: '港区晚报', sketch: '本地都市新闻号，通报体，转发多原创少' },
    { handle: 'tide_radio', displayName: '潮汐电台', sketch: '深夜电台账号，温吞文艺腔', activity: 'night' },
    { handle: 'sim_helper', displayName: '踩守卫的声明', sketch: '这条不该被建出来' },
    { handle: 'no_sketch_missing', displayName: '缺 sketch 的声明', sketch: '' },
  ],
}), 'utf-8');
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  ambient: { reuseIntervalSimMin: 60, anchorReuseIntervalSimMin: 5, historyCap: 3, historyExcerptChars: 10 },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);

async function run(): Promise<void> {
  const api = new FakeApi();
  const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'admin', tuning, {});
  const loggedIn = await roster.loadAndLogin();

  console.log('A. 旧名册迁移');
  const view = roster.list();
  const yuki = view.find((e) => e.handle === 'yuki_daily')!;
  ok(loggedIn === 5, `A1 旧 4 号 + 新锚点 1 号全部登录（${loggedIn}）`);
  ok(yuki.anchor === false && Array.isArray(yuki.history) && yuki.history.length === 0, 'A2 老条目按默认读出（anchor=false、history=[]）');
  ok(yuki.sketch === undefined, 'A3 老条目 sketch 缺省=待补写');

  console.log('B. 锚点声明同步');
  const news = view.find((e) => e.handle === 'harbor_news')!;
  const radio = view.find((e) => e.handle === 'tide_radio')!;
  ok(news.anchor === true && news.sketch === '本地都市新闻号，通报体，转发多原创少', 'B1 已有条目被回灌为锚点（anchor+sketch）');
  ok(radio.anchor === true && radio.style === 'anchor' && radio.activity === 'night', 'B2 新声明建号入册（style=anchor、activity 落位）');
  ok(api.created.length === 1 && api.created[0] === 'tide_radio', 'B3 只为新声明建号；踩守卫/缺 sketch 的声明跳过');
  const again = await roster.syncAnchors();
  ok(again.ok && again.created === 0 && again.updated === 0, 'B4 重复同步幂等（0 建 0 改）');

  console.log('C. 低曝光优先');
  // 全员无冷却压力（lastUsedAtSim=0、usedCount 有差），应挑 usedCount 最低且最久没露的 mono_box/late_owl 之一（按次键并列取先者）。
  const simNow = 100 * 60_000;
  const p1 = await roster.lease(undefined, 'neutral', new Set(), simNow, () => 0);
  ok(p1?.profile.handle === 'mono_box' || p1?.profile.handle === 'late_owl', `C1 低曝光者先上（@${p1?.profile.handle}）`);
  const first = p1!.profile.userId;
  const p2 = await roster.lease(undefined, 'neutral', new Set(), simNow, () => 0);
  ok(p2 !== null && p2.profile.userId !== first, `C2 次低曝光者随后（@${p2?.profile.handle}，不重复）`);

  console.log('D. 锚点冷却放宽');
  // 把余下三号（radio/yuki/news）也在 simNow 用掉——全员 lastUsedAtSim=simNow。
  // +10min 时刻：长尾冷却 60min 全被挡，锚点冷却 5min 已过——只有锚点能上。
  await roster.lease(undefined, 'neutral', new Set(), simNow, () => 0);
  await roster.lease(undefined, 'neutral', new Set(), simNow, () => 0);
  await roster.lease(undefined, 'neutral', new Set(), simNow, () => 0);
  const at10 = simNow + 10 * 60_000;
  const p3 = await roster.lease(undefined, 'neutral', new Set(), at10, () => 0);
  ok(p3 !== null && roster.list().find((e) => e.userId === p3.profile.userId)?.anchor === true, `D1 长尾全冷却时锚点可上（@${p3?.profile.handle}）`);

  console.log('E. 发言摘录');
  const monoId = roster.list().find((e) => e.handle === 'mono_box')!.userId;
  roster.recordPublished(monoId, '一二三四五六七八九十十一十二');
  roster.recordPublished(monoId, '短的');
  roster.recordPublished(monoId, '第三条');
  roster.recordPublished(monoId, '第四条挤掉第一条');
  const mono = roster.list().find((e) => e.userId === monoId)!;
  ok(mono.history.length === 3, `E1 滚动封顶 historyCap=3（${mono.history.length}）`);
  ok(!mono.history.some((h) => h.startsWith('一二三')) && mono.history[0] === '短的', 'E2 最老一条被挤掉');
  roster.recordPublished(monoId, '一二三四五六七八九十十一十二');
  const last = roster.list().find((e) => e.userId === monoId)!.history.at(-1)!;
  ok(last === '一二三四五六七八九十…', `E3 摘录按 historyExcerptChars=10 截取（${last}）`);
  const before = JSON.stringify(roster.list());
  roster.recordPublished('no-such-user', '空谈');
  ok(JSON.stringify(roster.list()) === before, 'E4 非册内账号静默忽略');

  console.log('F. 编辑器改条目');
  const u1 = roster.updateEntry({ userId: monoId, sketch: '大学生 cos 新人，穷但热情', activity: 'day' });
  const monoAfter = roster.list().find((e) => e.userId === monoId)!;
  ok(u1.ok && monoAfter.sketch === '大学生 cos 新人，穷但热情' && monoAfter.activity === 'day', 'F1 sketch/activity 改到');
  roster.updateEntry({ userId: monoId, sketch: '', activity: null });
  const monoCleared = roster.list().find((e) => e.userId === monoId)!;
  ok(monoCleared.sketch === undefined && monoCleared.activity === undefined, 'F2 空串/null 清空语义');
  roster.updateEntry({ userId: monoId, sketch: '重新写上' });
  const onDisk = JSON.parse(readFileSync(path.join(worldDir, 'ambient-roster.json'), 'utf-8')) as AmbientRosterFile;
  ok(onDisk.entries.find((e) => e.userId === monoId)?.sketch === '重新写上', 'F3 updateEntry 立即落盘可重读');
  ok(!u1.error && !roster.updateEntry({ userId: 'nope' }).ok, 'F4 查无此号返回错误');

  console.log('G. 现造兜底');
  // 全员进 threadUsed（一串一次硬排除）→ 凑不出老号 → 现造新号入册。
  const allIds = new Set(roster.list().map((e) => e.userId));
  const sizeBefore = roster.size();
  const minted = await roster.lease(undefined, 'neutral', allIds, at10 + 1, () => 0.42);
  ok(minted !== null && !allIds.has(minted?.profile.userId ?? '') && roster.size() === sizeBefore + 1, `G1 老号全不可用时现造新号（@${minted?.profile.handle}）`);

  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\n${failed === 0 ? '✅' : '❌'} roster smoke: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

void run();
