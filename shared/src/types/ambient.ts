/**
 * 氛围人口册（docs/m5-ambient-population.md）：世界的氛围账号从"发布时现租的一次性皮"
 * 升级为"持久的便宜人格"。人口册管驱动账号之外的两层人口——锚点氛围号（作者声明的常驻面孔，
 * 如新闻号/机构号）与长尾氛围号（生成的路人）。条目 = 皮 + 一句话人设 + 活跃档 + 露脸记账 + 发言摘录。
 * 本文件是人口册的对外契约（编辑器面板与模拟器控制口共用）；名册文件本体归模拟器单写。
 */

/** 活跃档：挑说话人名单时校验时段合理性（夜猫子不在早高峰发帖）。缺省 = 全天都可能出现。 */
export type AmbientActivity = 'day' | 'night' | 'always';
export const AMBIENT_ACTIVITIES: readonly AmbientActivity[] = ['day', 'night', 'always'];

/** 人口册条目视图（编辑器人口册面板 / 控制口共用）。 */
export interface AmbientEntryView {
  userId: string;
  handle: string;
  displayName: string;
  /** 内容语言代码（发帖语言，如 zh/en/ja/ko）。 */
  language: string;
  /** 生成时的风格名（观测用）。锚点号为 'anchor'。 */
  style: string;
  /** 一句话人设（自由文本，不绑话题词汇）。缺省 = 还没补写（首次进说话人名单时由批量调用顺手补）。 */
  sketch?: string;
  /** 锚点层标记：作者声明的常驻面孔（防露脸规则对它放宽）。 */
  anchor: boolean;
  activity?: AmbientActivity;
  /** 露脸记账。 */
  usedCount: number;
  lastUsedAtSim: number;
  /** 立场记账（防翻脸）。 */
  pro: string[];
  anti: string[];
  /** 最近发言摘录（滚动封顶）：下次进说话人名单时喂回，保口吻连贯。 */
  history: string[];
}

export interface AmbientRosterListResponse {
  entries: AmbientEntryView[];
}

/** 控制口：改一条人口册条目（单写者原则——名册由模拟器写，编辑器经控制口改）。 */
export interface AmbientEntryUpdateRequest {
  userId: string;
  /** 给出即整替；空串 = 清掉（回到"待补写"）。 */
  sketch?: string;
  /** 给出即整替；null = 清掉（回到缺省全天）。 */
  activity?: AmbientActivity | null;
}

/**
 * 锚点氛围号声明（作者写在 `data/worlds/<id>/ambient-anchors.json`）：世界一定要有的常驻配角
 * ——地方新闻号、圈内小 KOL、机构号。没有内心（不需要脾气；要脾气写 pure_sim 档案），
 * 开世界/同步时实体化建号入册 anchor=true。
 */
export interface AmbientAnchorDef {
  handle: string;
  displayName: string;
  /** 一句话人设（这个号是谁、发什么、什么口吻）。 */
  sketch: string;
  /** 内容语言代码；缺省 = 世界默认语言。 */
  language?: string;
  activity?: AmbientActivity;
  /** 初始关注名单（handle 列表，如"资讯号关注圈里所有大 V"）。同步实体化时只补不删建成真实关注边。 */
  follows?: string[];
}

export interface AmbientAnchorsFile {
  anchors: AmbientAnchorDef[];
}

/** 控制口：按锚点声明文件同步人口册（新声明建号入册、已有条目回灌 sketch/activity）。 */
export interface AmbientSyncAnchorsResponse {
  ok: boolean;
  created: number;
  updated: number;
  error?: string;
}
