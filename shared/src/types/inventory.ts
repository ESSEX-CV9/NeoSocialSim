/**
 * LLM 预生成库存（docs/llm-layer/m5-content-production.md §3 / §5.3）：批量预生成是世界成文内容的主体，
 * 按话题组织生产（长青 / 活跃两类）、生成时打标、复用受闸。存储在模拟器侧的世界级库存表
 * （npc-state.db，绝不进 world.db——真人不会有"预生成待发内容"）。
 *
 * 标记是闭集：与状态机动作请求用同一套词汇，agent 的产出 schema 即此闭集——
 * 自由文本标记状态机读不懂，等于没打（与上行桥"闭集工具"同一原则）。
 */

/** 立场闭集 = 回复意图四值 + neutral（顶层帖多为自我表达、不针对谁）。 */
export type InventoryStance = 'attack' | 'mock' | 'support' | 'earnest' | 'neutral';
export const INVENTORY_STANCES: readonly InventoryStance[] = ['attack', 'mock', 'support', 'earnest', 'neutral'];

/** 形态：顶层帖 / 回复（打包条目恒为顶层帖 + 树内回复）。 */
export type InventoryShape = 'standalone' | 'reply';

/** 寿命：长青（反复取用几乎不过期）/ 时事（随话题生灭，退潮作废）。 */
export type InventoryLifespan = 'evergreen' | 'topical';

/** 条目形态：松散成品（帖与回复都是一等公民）/ 结构化打包（热帖+配套回复树，整体按楼层发布）。 */
export type InventoryKind = 'loose' | 'package';

/** 打包树节点：正文 + 立场 + 说话人 + 楼中楼子回复。根节点是热帖本体。 */
export interface InventoryPackageNode {
  text: string;
  stance: InventoryStance;
  genre?: string;
  /**
   * 说话人（生成时绑定，v2 有主生成）：名单成员的 handle。与 newPersona 二选一；
   * 都缺 = 旧数据（v2 前生成），发布侧按跳过处理。
   */
  speaker?: string;
  /** 现造说话人（戏剧当事人）：一句话人设素描，发布时实体化为专属号（docs/m5-ambient-population.md 现造②）。 */
  newPersona?: { sketch: string };
  /** 楼主再发言：本楼由根帖作者发出（发布时解析为根楼实际账号；戏把楼主拉回来是常态）。 */
  op?: boolean;
  replies?: InventoryPackageNode[];
}

/** 一条库存条目（面板与消费端共用的视图形）。 */
export interface InventoryItemView {
  id: number;
  kind: InventoryKind;
  lifespan: InventoryLifespan;
  /** 话题 / 场景名（长青话题文件条目名，或活跃话题标题）。 */
  topic: string;
  shape: InventoryShape;
  stance: InventoryStance;
  genre?: string;
  /** loose 的正文；package 为根帖正文（冗余便查，整树在 pkg）。 */
  text: string;
  /**
   * 归属（v2 有主生成，docs/llm-layer/m5-content-production.md §3）：这条内容生成时绑定的说话人，
   * 发布只让主人发出、不换嘴。loose 必有（现造素描在入库前已实体化）；package 的角色表在 pkg 各节点
   * （根节点若绑定了已有账号则冗余到这里便查；当事人现造的根发布时才实体化，此处缺省）。
   * 旧数据（v2 前）无归属——发布侧按作废处理，不回落无主发布。
   */
  ownerUserId?: string;
  ownerHandle?: string;
  /**
   * 内容语言（账号一等属性、内容驱动的入参，见 memory account-language-attribute-and-ambient-l54）：
   * 库存条目的语言 → 发布时晚绑定挑「说这门语言」的账号。缺省 = 世界默认语言（身份语法 defaultLanguage）。
   */
  language?: string;
  /** kind=package 时的完整回复树。 */
  pkg?: InventoryPackageNode;
  /** 活跃话题来源（world.db topics 表 id）；长青条目无。退潮作废按此联动。 */
  sourceTopicId?: number;
  createdAtSim: number;
  usedCount: number;
  lastUsedAtSim: number;
  retired: boolean;
}

/** 控制口库存查询（编辑器库存观察面板经编辑器后端代理）。 */
export interface InventoryListRequest {
  topic?: string;
  shape?: InventoryShape;
  kind?: InventoryKind;
  /** 默认不含已退役条目。 */
  includeRetired?: boolean;
  limit?: number;
}
export interface InventoryListResponse {
  items: InventoryItemView[];
  /** 话题 → { standalone: 可用数, reply: 可用数 }（未退役），供面板水位一览。 */
  counts: Record<string, { standalone: number; reply: number }>;
}
