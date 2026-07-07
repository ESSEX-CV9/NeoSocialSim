import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AgentPromptOverride } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import type { ToolDefinition } from '../llm/types.js';
import { blk, renderStream, applyPromptOverrides, applyToolOverrides, type PromptBlock } from './blocks.js';
import { resolveAgentOverride } from './agent-prompt-config.js';
import { buildCaSystem } from '../agents/ca.js';
import { buildStatusSystem } from '../agents/status.js';
import { buildLifeSystem } from '../agents/life.js';
import { buildBatchSystem, buildBatchUserMessage, type BatchRequest } from '../agents/batch.js';

/**
 * 块化改造冒烟（Agent 提示词作者覆盖系统 · 第一步，纯本地）：
 *  ① 零回归——四类写死系统提示词经块化重拼后与原单串逐字节一致（golden 为原文全串）；
 *  ② 块覆盖合并——静态块 override / 前后插入 / 重排 / 动态块 override 被忽略；
 *  ③ 工具说明覆盖——只改 description、schema 不动、按工具名定位；
 *  ④ renderStream——空块跳过、headed 格式。
 * 跑：npm run smoke:blocks -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

// ─── golden：四类系统提示词的原文全串（块化前的写死单串，逐字节比对）───
const GOLDEN_BATCH = `你为一个模拟社交平台批量预写"路人内容"。这些内容之后会由各种普通账号在合适的时机发出，
所以：彼此之间必须明显不同（立场/语气/长度/切入点都要岔开）、像真人随手发的帖子而不是文案、
不要提及具体的人名或只有某个人才知道的事（发它的人是谁还未定）、不要编号不要解释。
回复类内容是"看到该话题下某条帖后的路人反应"，写成能挂在多数同话题帖子下都成立的样子。
按给定的立场配比大致分布（不必精确），每条用工具提交时带上它的立场标记。`;

const GOLDEN_CA = `你是内容生产前的"档案员"。写手马上要以某个角色的身份发内容，ta 的人设、近况、本次任务都会给你。
写手已经知道近期窗口内的一切——你的职责是翻**窗口之外**的东西：更早的旧帖、跟相关人的旧往来、ta 过去做完的事、世界设定里与本次相关的背景。
用工具按需查：search_posts 按关键词搜旧帖（可限定作者 author 和时间段 sinceDate/untilDate，翻几个月前的事就圈时段）、
search_user_interactions 查 ta 和某人过去的互相回复与引用（回复某人前先看看旧往来）、
search_archived_lifelines 翻 ta 自己已经做完归档的事的全记录（简报里的归档索引提示有什么可翻）、
get_user_posts 看某人的帖、browse_timeline 看大家最近在聊什么、read_lore/list_lore 查世界设定（设定索引在简报里）、read_npc_profile 看某人是谁。
不要自己写帖子、不要做任何发帖/点赞动作。最后把找到的**增量信息**整理成一份材料交给写手；
写手已有的信息不要复述；确实没有值得补的就明说"没有需要补充的"。
ta 标注"未公开"的私事只供你判断检索方向，**不得**写进给写手的材料。`;

const GOLDEN_STATUS = `你负责回写一个社交平台角色的内心状态。看刚发生在 ta 身上的事，结合 ta 的人设与各参数当前值，
判断对 ta 的情绪/自信等意味着什么，调用 emit_param_ops 调整相关参数。你不直接填数字，只用粗粒度档位：
- 增量(kind=delta)：direction=up/down + level=幅度档（尊重历史，日常默认）；
- 状态(kind=state)：anchor=极端档（覆盖历史，仅用于彻底打到底/捧上天）。
一次可同时调多个参数；没什么变化就别调。只动给出的可调参数。`;

const GOLDEN_LIFE = `你在维护一个社交平台角色的"线下生活"——她现实里正在忙什么。按人设、剧情引导、正在发生的事和她最近的经历，把她的日子往前推：
- update_line 推进进行中的事：改写现状叙述（进展到哪、她的感受、接下来预期），写满写具体，不许一句话糊弄；
- 自然完结的事用 close_line 归档（附一行总结）；有新的事自然开始就 open_line（别超过给定的同时进行上限）；
- set_intents 排她接下来这段时间的发帖计划（几条、大约几小时后、想聊什么、绑哪条线）。会整体替换她现有的待发计划；忙碌期可以少排甚至不排；
- 生活需要时 adjust_schedule 临时改作息（如赶工通宵）；用 search_media 搜素材、link_media 关联到条目（如"成品照"）。
标注 private 的事照常维护，但那是她不公开的部分。"世界正在发生的事"只能以她可能听说/亲历的方式影响她的日子——用她的视角转述进条目，别照抄原文。
一切推进要与流逝的时间相称：过了多久，日子就过了多久。最后用两三句话总结这次推进。`;

function run(): void {
  // ── ① 零回归：系统提示词逐字节一致 ──
  ok(buildBatchSystem() === GOLDEN_BATCH, 'batch 系统提示词块化后逐字节一致');
  ok(buildCaSystem() === GOLDEN_CA, 'CA 系统提示词块化后逐字节一致');
  ok(buildStatusSystem() === GOLDEN_STATUS, 'Status 系统提示词块化后逐字节一致');
  ok(buildLifeSystem() === GOLDEN_LIFE, '生活推演系统提示词块化后逐字节一致');

  // batch 用户消息零回归 + 键锁定（需 tuning 取立场配比）
  const cfg = loadConfig();
  const WORLD = 'blocks-smoke';
  const worldDir = path.join(cfg.dataDir, 'worlds', WORLD);
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(worldDir, { recursive: true });
  const tuning = new TuningService(cfg.dataDir);
  tuning.load(WORLD);
  const looseReq: BatchRequest = { mode: 'loose', topic: '测试话题', desc: '大家聊什么', language: 'zh', posts: 3, replies: 5 };
  const baseUser = buildBatchUserMessage(looseReq, tuning);
  ok(baseUser.startsWith('【话题】测试话题\n大家聊什么'), 'batch 用户消息首块为话题');
  ok(baseUser.includes('【立场配比（大致）】') && baseUser.includes('submit_inventory'), 'batch 用户消息含配比与任务');

  // ── ② 块覆盖合并 ──
  // 静态块 override（batch sys.role）
  const ovRole: AgentPromptOverride = { blocks: { 'sys.role': { override: '改写的角色说明' } } };
  ok(buildBatchSystem(ovRole).startsWith('改写的角色说明\n'), '静态块 override 整替生效');
  // 前后插入（sys.mix 后插入）
  const ovAfter: AgentPromptOverride = { blocks: { 'sys.mix': { after: '追加尾注' } } };
  ok(buildBatchSystem(ovAfter).endsWith('立场标记。\n\n追加尾注'), '块 after 插入生效');
  const ovBefore: AgentPromptOverride = { blocks: { 'sys.role': { before: '开场白' } } };
  ok(buildBatchSystem(ovBefore).startsWith('开场白\n\n你为一个'), '块 before 插入生效');
  // 重排 system 顺序
  const ovOrder: AgentPromptOverride = { order: { system: ['sys.mix', 'sys.role', 'sys.rules'] } };
  ok(buildBatchSystem(ovOrder).startsWith('按给定的立场配比'), 'order 重排 system 块生效');
  // 动态块 override 被忽略（batch 用户消息 data.topic 是动态块）
  const ovDynOverride: AgentPromptOverride = { blocks: { 'data.topic': { override: '不该生效' } } };
  ok(buildBatchUserMessage(looseReq, tuning, ovDynOverride) === baseUser, '动态块 override 被忽略');
  // 动态块前插入生效
  const ovDynBefore: AgentPromptOverride = { blocks: { 'data.topic': { before: '重点提示' } } };
  ok(buildBatchUserMessage(looseReq, tuning, ovDynBefore).startsWith('重点提示\n\n【话题】'), '动态块 before 插入生效');

  // 纯函数 applyPromptOverrides
  const raw: PromptBlock[] = [blk('a', 'A', 'static', 'aa'), blk('b', 'B', 'dynamic', 'bb'), blk('c', 'C', 'static', 'cc')];
  const merged = applyPromptOverrides('user', raw, { blocks: { a: { override: 'X' }, b: { override: 'Y' } } });
  ok(merged[0]!.text === 'X' && merged[1]!.text === 'bb', 'applyPromptOverrides：静态块换、动态块 override 不换');
  const reordered = applyPromptOverrides('user', raw, { order: { user: ['c', 'a'] } });
  ok(reordered.map((b) => b.key).join(',') === 'c,a,b', 'applyPromptOverrides：order 列出的排前、未列出的接末尾保序');
  ok(applyPromptOverrides('user', raw).length === 3, 'applyPromptOverrides：无 ov 原样返回');

  // ── ③ 工具说明覆盖 ──
  const tools: ToolDefinition[] = [
    { name: 'search_media', description: '原说明', input_schema: { type: 'object', properties: { q: { type: 'string' } } } },
    { name: 'attach_media', description: '别的', input_schema: { type: 'object', properties: {} } },
  ];
  const tOv = applyToolOverrides(tools, { tools: { search_media: { description: '新说明' } } });
  ok(tOv[0]!.description === '新说明' && tOv[1]!.description === '别的', '工具 description 按名覆盖、其余不动');
  ok(JSON.stringify(tOv[0]!.input_schema) === JSON.stringify(tools[0]!.input_schema), '工具 schema 不受覆盖影响');
  ok(applyToolOverrides(tools) === tools, '无 ov 时工具原样返回');

  // ── ④ renderStream ──
  const withEmpty: PromptBlock[] = [blk('p', 'P', 'static', ''), blk('q', 'Q', 'static', 'qq'), blk('r', 'R', 'static', '')];
  ok(renderStream(withEmpty) === 'qq', 'renderStream 跳过空块');
  ok(renderStream([blk('x', 'X', 'static', 'xx')], { headed: true }) === '【X】\nxx', 'renderStream headed 格式');
  ok(renderStream([blk('a', 'A', 'static', 'a'), blk('b', 'B', 'static', 'b')], { sep: '\n' }) === 'a\nb', 'renderStream 自定分隔符');

  // ── ⑤ 两层配置读取与合并（全局 < 世界级，逐块逐字段就近取值）──
  const cfgRoot = path.join(worldDir, '_cfgtest');
  mkdirSync(path.join(cfgRoot, 'global-config'), { recursive: true });
  mkdirSync(path.join(cfgRoot, 'worlds', 'W'), { recursive: true });
  writeFileSync(path.join(cfgRoot, 'global-config', 'agent-prompts.json'), JSON.stringify({
    version: 1,
    agents: {
      ca: {
        blocks: { 'sys.role': { override: 'G-role', before: 'G-before' }, 'sys.tools': { after: 'G-after' } },
        tools: { search_posts: { description: 'G-desc' } },
        prefill: 'G-pre',
      },
    },
  }));
  writeFileSync(path.join(cfgRoot, 'worlds', 'W', 'agent-prompts.json'), JSON.stringify({
    version: 1,
    agents: { ca: { blocks: { 'sys.role': { override: 'W-role' } }, prefill: 'W-pre' } },
  }));
  const m = resolveAgentOverride(cfgRoot, 'W', 'ca');
  ok(m?.blocks?.['sys.role']?.override === 'W-role', '世界级盖全局：sys.role.override');
  ok(m?.blocks?.['sys.role']?.before === 'G-before', '逐字段合并：世界未写的 before 保留全局值');
  ok(m?.blocks?.['sys.tools']?.after === 'G-after', '全局层块保留（世界未写该块）');
  ok(m?.tools?.search_posts?.description === 'G-desc', '工具覆盖取全局层（世界未写）');
  ok(m?.prefill === 'W-pre', 'prefill 世界级盖全局');
  ok(resolveAgentOverride(cfgRoot, 'W', 'status') === undefined, '未配置的 agent 解析为 undefined');
  ok(resolveAgentOverride(cfgRoot, 'nonexist', 'ca')?.blocks?.['sys.role']?.override === 'G-role', '世界文件缺失时只用全局层');

  rmSync(worldDir, { recursive: true, force: true });
}

try {
  run();
} catch (err) {
  console.error(err);
  failed++;
}
console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
