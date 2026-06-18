// 批量生成二游核心内容池（global 原子层 + 通用模式语法 + demo 三游戏 24 池）+ 重配 demo 三账号。
// 一条一文件、无 BOM。用 node 运行（含中文，避开 tsx 预扫描 quirk）：node scripts/gen-erya-pools.mjs
import { writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const GLOBAL = path.join(ROOT, 'data', 'global-pools');
const DEMO = path.join(ROOT, 'data', 'worlds', 'demo');

function writeJson(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2), 'utf-8'); // 无 BOM
}
function clearDir(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir)) rmSync(path.join(dir, e), { recursive: true, force: true });
}

// ---------- 全局原子组件（入 git，跨场景复用） ----------
const GLOBAL_COMPONENTS = {
  中性口头: ['说真的', '讲道理', '不是', '我寻思', '客观讲', '平心而论', '老实讲', '怎么说呢', '有一说一', '认真说'],
  中性评述: ['中规中矩', '还行吧', '有进步', '见仁见智', '褒贬不一', '得看后续', '各有取舍', '不好说', '一般般', '凑合'],
  正面情绪: ['爱了', '太顶了', '绝了', '封神', '泪目', '上头', '真香', 'awsl', '狠狠拿捏', '好评如潮', '心动了', '磕到了'],
  负面情绪: ['麻了', '蚌埠住了', '无语', '绷不住了', '急了', '难绷', '笑不出来', '划走了', '告辞', '破防', '逆天', '看不懂'],
  黑话收尾: ['典中典', '懂的都懂', '就这', '绷', '乐', '赢', '急', '属于是', '蚌', '6', '哈基米', '孝'],
  夸夸词: ['天花板', '拉满', '遥遥领先', '封神之作', '顶配', '碾压级', '行业标杆', 'yyds', '断层第一', '独一档', '无敌了'],
  吐槽词: ['拉胯', '答辩', '史诗级翻车', '雷点满满', '稀烂', '抽象', '摆烂', '恰烂钱', '画饼', '糊弄', '诈骗', '一坨'],
  阴阳词: ['不愧是你', '懂了懂了', '我就静静看着', '赢两次', '真有你的', '格局打开', '难绷', '高，实在是高', '问题不大', '可以的'],
  挑衅引子: ['就这？', '你行你上', '急了急了', '破防了？', '笑死谁惯的', '单押一个', '开始了开始了', '又来了', '蚌埠住了'],
  追问: ['有一说一', '不是我说', '摸着良心讲', '真要比的话', '就事论事', '说句公道话', '客观来讲'],
  // 以下四个为"被池子按游戏覆盖"的槽位，但组件库须自带通用兜底片段——否则单独预览语法（无池上下文）会组装失败。
  作品主体: ['这游戏', '这版本', '新内容', '新角色', '这次更新', '主线剧情', '这波', '新活动'],
  卖点: ['美术', '玩法', '剧情', '音乐', '角色设计', '演出', '手感', '世界观'],
  雷点: ['优化', '数值', '卡池', '玩法', '平衡', '肝度', '内容量', '抽卡'],
  对家: ['隔壁', '对家', '某游戏', '友商', '隔壁那个', '另一家'],
};

// ---------- 通用模式语法（入 git，引用通用组件 + 池级覆盖的游戏组件） ----------
const S = (c, opt, prob) => (opt ? { components: [c], optional: true, prob } : { components: [c] });
const GLOBAL_GRAMMARS = {
  '正常讨论-短': { slots: [S('中性口头', true, 0.5), S('作品主体'), S('中性评述')] },
  '正常讨论-中': { slots: [S('中性口头', true, 0.6), S('作品主体'), S('卖点'), S('中性评述'), S('追问', true, 0.5)] },
  '吹捧-短': { slots: [S('作品主体'), S('夸夸词'), S('正面情绪', true, 0.6)] },
  '吹捧-中': { slots: [S('中性口头', true, 0.5), S('作品主体'), S('卖点'), S('夸夸词'), S('正面情绪')] },
  '贬低-短': { slots: [S('作品主体'), S('雷点'), S('吐槽词'), S('负面情绪', true, 0.5)] },
  '贬低-中': { slots: [S('中性口头', true, 0.5), S('作品主体'), S('雷点'), S('吐槽词'), S('负面情绪')] },
  '挑衅-短': { slots: [S('挑衅引子', true, 0.5), S('对家'), S('阴阳词'), S('黑话收尾', true, 0.5)] },
  '挑衅-中': { slots: [S('挑衅引子'), S('对家'), S('雷点'), S('阴阳词'), S('黑话收尾', true, 0.5)] },
};

// ---------- 三游戏内容（池级覆盖片段） ----------
const GAMES = {
  原神: {
    主体: ['这版本', '枫丹', '纳塔', '新角色', '深渊', '新主线', '璃月', '雷神', '纳西妲', '那维莱特', '抽卡池', '过场演出'],
    卖点: ['美术', '演出动画', '地图探索', '剧情', '世界观', '角色塑造', '配乐', '建模', '过场'],
    雷点: ['挤牙膏', '数值贬值', '卡池', '内容荒', '优化', '换皮玩法', '体力墙', '战斗手感'],
    对家: ['鸣潮', '缝合怪', '库洛那个', '抄袭的', '隔壁手游', '某新游'],
    对家雷点: ['缝合', '抄袭', '优化稀烂', '凉得快', '数据造假', '买量', '剧情稀碎'],
  },
  鸣潮: {
    主体: ['这游戏', '新版本', '声骸系统', '今汐', '长离', '忌炎', '椿', '战斗手感', '新主线', '连招', '共鸣链'],
    卖点: ['战斗手感', '动作演出', '连招深度', '建模', '角色设计', '跑图丝滑', '战斗系统'],
    雷点: ['优化', '建模穿模', '活动重复', '数值膨胀', '剧情演出', '卡顿', '体力'],
    对家: ['原神', '原批', '米哈游那个', '养老游戏', '点点点', '回合制那个', '隔壁'],
    对家雷点: ['挤牙膏', '养老', '点点点', '数值贬值', '内容荒', '吃老本', '战斗稀烂'],
  },
  明日方舟: {
    主体: ['这游戏', '新活动', '危机合约', '集成战略', '新干员', '银灰', '凯尔希', '新主线', '肉鸽', '塔防关', '剧情'],
    卖点: ['剧情', '音乐', '美术风格', '世界观', '干员设计', '活动叙事', '演出'],
    雷点: ['肝度', '平衡性', '卡池歪', '数值通胀', '玩法单调', '赤金', '养成肝'],
    对家: ['二游新游', '抽卡手游', '缝合的', '只会卖色相的', '原神', '鸣潮', '隔壁'],
    对家雷点: ['缝合', '卖色相', '数值膨胀', '氪金', '换皮', '没内容', '剧情拉胯'],
  },
};

const MODES = {
  正常讨论: { grammars: ['正常讨论-短', '正常讨论-中'], override: (g) => ({ 作品主体: g.主体, 卖点: g.卖点 }) },
  吹捧: { grammars: ['吹捧-短', '吹捧-中'], override: (g) => ({ 作品主体: g.主体, 卖点: g.卖点 }) },
  贬低: { grammars: ['贬低-短', '贬低-中'], override: (g) => ({ 作品主体: g.主体, 雷点: g.雷点 }) },
  挑衅: { grammars: ['挑衅-短', '挑衅-中'], override: (g) => ({ 对家: g.对家, 雷点: g.对家雷点 }) },
};
const LENGTHS = { 短: 'short', 中: 'medium' };

// ---------- 写盘 ----------
// 1) 清掉旧 demo 二游内容（新结构取代）：components / grammars / scene-pools。
clearDir(path.join(DEMO, 'components'));
clearDir(path.join(DEMO, 'grammars'));
clearDir(path.join(DEMO, 'scene-pools'));

// 2) 全局原子组件（覆盖同名、深化）。
for (const [name, frags] of Object.entries(GLOBAL_COMPONENTS)) {
  writeJson(path.join(GLOBAL, 'components', `${name}.json`), { [name]: frags });
}
// 3) 全局通用模式语法。
for (const [name, g] of Object.entries(GLOBAL_GRAMMARS)) {
  writeJson(path.join(GLOBAL, 'grammars', `${name}.json`), { [name]: g });
}

// 4) demo 二游池：作品 × 模式 × 篇幅，按作品分组（子文件夹）。
let poolCount = 0;
for (const [game, g] of Object.entries(GAMES)) {
  for (const [mode, mdef] of Object.entries(MODES)) {
    for (const [lenLabel, lenVal] of Object.entries(LENGTHS)) {
      const id = `${game}-${mode}-${lenLabel}`;
      const grammarRef = mdef.grammars.find((gr) => gr.endsWith(`-${lenLabel}`));
      const pool = {
        dimensions: { 作品: game, 模式: mode, 篇幅: lenVal, 形态: 'standalone' },
        allowedModes: ['pure_sim'],
        grammars: [{ ref: grammarRef, weight: 1 }],
        fragments: mdef.override(g),
      };
      writeJson(path.join(DEMO, 'scene-pools', game, `${id}.json`), { [id]: pool });
      poolCount++;
    }
  }
}

// 5) 重配 demo 三账号（模式亲和路由出腔调差异）。
const profiles = [
  {
    userId: 1, handle: 'linchen_ph', drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: 40, morality: 50 }, interests: ['原神'], factions: ['原神', '二游玩家', '米哈游'],
    chronotype: 'balanced',
    poolAffinities: { 原神: 1, 鸣潮: 0, 明日方舟: 0, 灌水: 0, 正常讨论: 1, 吹捧: 1, 贬低: 0, 挑衅: 0 },
  },
  {
    userId: 2, handle: 'yoyo_eats', drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: 10, morality: 40 }, interests: ['美食', '日常'], factions: ['美食'],
    chronotype: 'early',
    poolAffinities: { 灌水: 1, 原神: 0, 鸣潮: 0, 明日方舟: 0 },
  },
  {
    userId: 3, handle: 'techmaru', drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: -50, morality: -20 }, interests: ['鸣潮'], factions: ['鸣潮', '二游玩家', '库洛'],
    chronotype: 'night',
    poolAffinities: { 鸣潮: 1, 原神: 0, 明日方舟: 0, 灌水: 0, 挑衅: 1, 贬低: 0.6, 正常讨论: 0.4, 吹捧: 0.3 },
  },
];
writeJson(path.join(DEMO, 'npc-profiles.json'), { profiles });

console.log(`global 组件 ${Object.keys(GLOBAL_COMPONENTS).length} / 语法 ${Object.keys(GLOBAL_GRAMMARS).length}；demo 二游池 ${poolCount}；npc 档案 ${profiles.length} 重配。`);
