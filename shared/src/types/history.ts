import type { InventoryStance } from './inventory.js';

/**
 * 铺历史（开新世界给时间线填过去的帖子，剩余功能清单 #30）：作者选话题 + 时间段 + 数量，
 * 模拟器复用批量写手按话题产一批草稿（不入库）→ 作者在编辑器逐条审核改弃 → 采纳的以回溯时间戳发出。
 * 生成与入库都在模拟器侧（人口/话题/大模型都在那儿），编辑器经控制口代理；两步无状态：草稿带全信息、
 * 入库把审核后的草稿原样送回。
 */

/** 给一批话题生成历史帖草稿的请求（编辑器 → 模拟器控制口 /history/draft）。 */
export interface HistoryDraftRequest {
  /** 选中的话题名清单。 */
  topics: string[];
  /** 时间段起（世界模拟毫秒）。 */
  fromSim: number;
  /** 时间段止。 */
  toSim: number;
  /** 每话题生成的松散顶层帖条数。 */
  postsPerTopic: number;
  /** 是否连"当年热帖串"（一条帖 + 一串回复）一起生成。 */
  includePackages: boolean;
}

/** 一条松散历史帖草稿。 */
export interface HistoryDraftPost {
  /** 行 id（编辑器审核用；模拟器生成时给）。 */
  id: string;
  topic: string;
  /** 现成账号的 @handle（存在的说话人）。 */
  speaker?: string;
  /** 现成账号昵称（供审核显示）。 */
  displayName?: string;
  /** 现造说话人的一句话素描（入库时才建号）。 */
  newSketch?: string;
  text: string;
  stance: InventoryStance;
  genre?: string;
  /** 建议发布时刻（世界模拟毫秒；作者可改）。 */
  atSim: number;
}

/** 打包串草稿的一个楼层（扁平存，parent 指向本串某层）。 */
export interface HistoryDraftThreadNode {
  text: string;
  stance: InventoryStance;
  /** 现成账号 @handle。 */
  speaker?: string;
  displayName?: string;
  /** 现造说话人素描（入库时建号）。 */
  newSketch?: string;
  /** 楼主再发言（= 根帖作者）。 */
  op?: boolean;
  /** 父楼在本串 nodes 里的下标（0-based）；根帖 = -1。 */
  parent: number;
}

/** 一个打包串草稿（根帖 + 回复树，拍平成楼层序列，nodes[0] = 根帖）。 */
export interface HistoryDraftThread {
  /** 行 id。 */
  id: string;
  topic: string;
  /** 根帖时刻（回复依次略后，入库时派生；作者改根帖时刻即整串平移）。 */
  atSim: number;
  nodes: HistoryDraftThreadNode[];
}

export interface HistoryDraftResponse {
  ok: boolean;
  posts: HistoryDraftPost[];
  threads: HistoryDraftThread[];
  /** 逐话题提示（组不出说话人名单 / 无档案 / 生成失败）。 */
  notes?: string[];
  error?: string;
}

/** 入库请求：作者审核后（可能改过正文/时刻）采纳的草稿（编辑器 → 控制口 /history/commit）。 */
export interface HistoryCommitRequest {
  posts: HistoryDraftPost[];
  threads: HistoryDraftThread[];
}

export interface HistoryCommitResponse {
  ok: boolean;
  /** 落库的顶层帖数（含打包根帖）。 */
  postsCreated: number;
  /** 落库的回复数。 */
  repliesCreated: number;
  /** 新建的说话人账号数。 */
  minted: number;
  /** 逐条失败提示。 */
  notes?: string[];
  error?: string;
}
