import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AgentPromptOverride } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import type { ToolDefinition } from '../llm/types.js';
import { blk, renderStream, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from './blocks.js';
import { resolveAgentOverride } from './agent-prompt-config.js';
import { describeAgentPrompts } from './agent-prompt-schema.js';
import { languageEnName, resolveContentLanguage } from './content-language.js';
import { buildCaSystem, isCaNoMaterial } from '../agents/ca.js';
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

function run(): void {
  // ── ① XML 分区结构 + 英文脚手架 + 占位符回填（设计 m5-agent-prompt-defaults）──
  const caParams = { windowHours: 48, contentLanguage: 'Chinese' };
  const caSys = buildCaSystem(caParams);
  ok(caSys.includes('<role>') && caSys.includes('research assistant') && caSys.includes('<how_to_work>'), 'CA 系统提示词 XML 分区（role/how_to_work）');
  ok(caSys.includes('<environment>') && caSys.includes('<examples>') && caSys.includes('Bad:'), 'CA 系统提示词含输入结构声明与好坏例对照');
  ok(caSys.includes('last 48 in-world hours') && caSys.includes('briefing in Chinese') && !caSys.includes('{{'), 'CA 占位符回填（windowHours/contentLanguage）');
  const batchSys = buildBatchSystem({ contentLanguage: 'Chinese' });
  ok(batchSys.startsWith('<role>') && batchSys.includes('bulk content-writing agent') && batchSys.includes('<rules>'), 'batch 系统提示词 XML 分区');
  ok(batchSys.includes('Write every item in Chinese.'), 'batch 输出语言占位符回填');
  const statusSys = buildStatusSystem();
  ok(statusSys.includes('<role>') && statusSys.includes('<how_to_adjust>') && statusSys.includes('<rules>') && statusSys.includes('<examples>'), 'Status 系统提示词 XML 分区（含好坏例）');
  const lifeSys = buildLifeSystem({ contentLanguage: 'Chinese' });
  ok(lifeSys.includes('<role>') && lifeSys.includes('<environment>') && lifeSys.includes('<how_to_work>') && lifeSys.includes('<narrative>'), '生活推演系统提示词 XML 分区（含输入结构声明）');
  ok(lifeSys.includes('Write all narration in Chinese'), '生活推演内容语言回填');

  // CA 空料哨兵
  ok(isCaNoMaterial('No additional material.') && isCaNoMaterial(' "no additional material" '), 'CA 空料哨兵识别（含引号/无句点变体）');
  ok(!isCaNoMaterial('Two facts: ... No additional material beyond these.'), 'CA 空料哨兵不误伤正常材料');

  // 内容语言解析
  ok(languageEnName('zh') === 'Chinese' && languageEnName('xx') === 'xx', '语言码→英文名（未知码原样）');
  ok(resolveContentLanguage(loadConfig().dataDir, 'nonexist-world', 'ja') === 'Japanese', '账号语言优先于世界默认');

  const cfg = loadConfig();
  const WORLD = 'blocks-smoke';
  const worldDir = path.join(cfg.dataDir, 'worlds', WORLD);
  rmSync(worldDir, { recursive: true, force: true });
  mkdirSync(worldDir, { recursive: true });
  const tuning = new TuningService(cfg.dataDir);
  tuning.load(WORLD);
  const looseReq: BatchRequest = {
    mode: 'loose', topic: '测试话题', desc: '大家聊什么', language: 'zh', posts: 3,
    cast: [{ userId: '1', handle: 'someone', displayName: '某人', sketch: '普通用户', history: [], stances: ['support', 'earnest', 'neutral', 'mock', 'attack'], source: 'ambient', needsSketch: false }],
  };
  const baseUser = buildBatchUserMessage(looseReq, tuning);
  ok(baseUser.includes('<topic>\n测试话题\n大家聊什么\n</topic>'), 'batch 用户消息话题 XML 块');
  ok(baseUser.includes('<stance_mix>') && baseUser.includes('submit_inventory') && !baseUser.includes('【'), 'batch 用户消息 XML 化（含配比与任务、无【】）');
  ok(baseUser.includes('write up to 3 top-level posts') && !baseUser.includes('{{'), 'batch 任务块条数占位符回填');
  ok(baseUser.includes('<cast>') && baseUser.includes('(@someone)'), 'batch 名单数据块（v2 有主生成）');
  ok(!baseUser.includes('<language>'), 'batch 语言数据块退役（并入系统 rules）');

  // ── ② 块覆盖合并（键=XML 标签名）──
  const ovRole: AgentPromptOverride = { blocks: { role: { override: '改写的角色说明' } } };
  ok(buildBatchSystem({ contentLanguage: 'Chinese' }, ovRole).includes('<role>\n改写的角色说明\n</role>'), '静态块 override 整替生效');
  const ovAfter: AgentPromptOverride = { blocks: { rules: { after: '追加尾注' } } };
  ok(buildBatchSystem({ contentLanguage: 'Chinese' }, ovAfter).includes('in Chinese.\n追加尾注\n</rules>'), '块 after 插入生效');
  const ovBefore: AgentPromptOverride = { blocks: { role: { before: '开场白' } } };
  ok(buildBatchSystem({ contentLanguage: 'Chinese' }, ovBefore).includes('<role>\n开场白\nYou are a bulk'), '块 before 插入生效');
  const ovOrder: AgentPromptOverride = { order: { system: ['rules', 'role'] } };
  ok(buildBatchSystem({ contentLanguage: 'Chinese' }, ovOrder).startsWith('<rules>'), 'order 重排 system 块生效');
  const ovLangInOverride: AgentPromptOverride = { blocks: { rules: { override: '规则改写，语言 {{contentLanguage}}。' } } };
  ok(buildBatchSystem({ contentLanguage: 'Japanese' }, ovLangInOverride).includes('语言 Japanese。'), '作者覆盖文里的占位符同样回填');
  const ovDynOverride: AgentPromptOverride = { blocks: { topic: { override: '不该生效' } } };
  ok(buildBatchUserMessage(looseReq, tuning, ovDynOverride) === baseUser, '动态块 override 被忽略');
  const ovDynBefore: AgentPromptOverride = { blocks: { topic: { before: '重点提示' } } };
  ok(buildBatchUserMessage(looseReq, tuning, ovDynBefore).includes('<topic>\n重点提示\n测试话题'), '动态块 before 插入生效');

  // 纯函数 fillPlaceholders
  const filled = fillPlaceholders([blk('t', 'T', 'static', 'a {{x}} b {{missing}}', 'g')], { x: 7 });
  ok(filled[0]!.text === 'a 7 b {{missing}}', 'fillPlaceholders：有参回填、缺参原样保留');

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
  // 启用/禁用（清单 #17）：enabled=false 从工具面剔除、其余保留；undefined/true 保留
  const tTog = applyToolOverrides(tools, { tools: { search_media: { enabled: false } } });
  ok(tTog.length === 1 && tTog[0]!.name === 'attach_media', 'enabled:false 从工具面剔除该工具');
  ok(applyToolOverrides(tools, { tools: { search_media: { enabled: true } } }).length === 2, 'enabled:true 保留工具');

  // ── ④ renderStream / renderXml ──
  const withEmpty: PromptBlock[] = [blk('p', 'P', 'static', ''), blk('q', 'Q', 'static', 'qq'), blk('r', 'R', 'static', '')];
  ok(renderStream(withEmpty) === 'qq', 'renderStream 跳过空块');
  ok(renderStream([blk('x', 'X', 'static', 'xx')], { headed: true }) === '【X】\nxx', 'renderStream headed 格式');
  ok(renderStream([blk('a', 'A', 'static', 'a'), blk('b', 'B', 'static', 'b')], { sep: '\n' }) === 'a\nb', 'renderStream 自定分隔符');
  ok(renderXml([blk('x', 'X', 'static', 'xx', 'role')]) === '<role>\nxx\n</role>', 'renderXml 单块包标签');
  ok(renderXml([blk('a', 'A', 'static', 'a1', 'st'), blk('b', 'B', 'static', 'a2', 'st')]) === '<st>\na1\na2\n</st>', 'renderXml 连续同组合并');
  ok(renderXml([blk('e', 'E', 'static', '', 'g'), blk('q', 'Q', 'static', 'qq', 'g2')]) === '<g2>\nqq\n</g2>', 'renderXml 跳过空块');
  ok(renderXml([blk('r', 'R', 'static', 'raw')]) === 'raw', 'renderXml 无 group 裸文本');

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

  // 核心工具保护（清单 #17）：手写禁用核心工具，解析层剥掉（常开）；非核心工具的禁用保留
  mkdirSync(path.join(cfgRoot, 'worlds', 'W3'), { recursive: true });
  writeFileSync(path.join(cfgRoot, 'worlds', 'W3', 'agent-prompts.json'), JSON.stringify({
    version: 1,
    agents: { rp_round: { tools: { submit_post: { enabled: false }, like_post: { enabled: false } } } },
  }));
  const rp = resolveAgentOverride(cfgRoot, 'W3', 'rp_round');
  ok(rp?.tools?.submit_post?.enabled === undefined, '核心工具 submit_post 的禁用被解析层剥掉（常开）');
  ok(rp?.tools?.like_post?.enabled === false, '非核心工具 like_post 的禁用保留');

  // ── ⑥ schema 工具元信息（覆盖面板「工具说明」列的默认值来源）──
  const schema = describeAgentPrompts();
  const caAgent = schema.agents.find((a) => a.id === 'ca')!;
  ok(caAgent.tools.some((t) => t.name === 'search_posts' && t.description.length > 0), 'schema：CA 工具含 search_posts + 默认说明');
  ok(schema.agents.find((a) => a.id === 'status')!.tools.some((t) => t.name === 'emit_param_ops'), 'schema：Status 工具含 emit_param_ops');
  ok(schema.agents.find((a) => a.id === 'batch')!.tools.length === 2, 'schema：batch 两个提交工具');
  ok(schema.agents.every((a) => a.blocks.length > 0), 'schema：每个 agent 都有块结构');
  // 核心工具标记（清单 #17）：产出工具标 core、非核心不标、ca 全不标
  const rpRoundTools = schema.agents.find((a) => a.id === 'rp_round')!.tools;
  ok(rpRoundTools.find((t) => t.name === 'submit_post')?.core === true, 'schema：核心工具 submit_post 标 core');
  ok(rpRoundTools.find((t) => t.name === 'like_post')?.core !== true, 'schema：非核心工具 like_post 不标 core');
  ok(schema.agents.find((a) => a.id === 'ca')!.tools.every((t) => !t.core), 'schema：CA 无核心工具（全可关）');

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
