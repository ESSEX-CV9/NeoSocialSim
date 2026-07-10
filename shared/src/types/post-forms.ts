/**
 * 发帖形态类别注册表（docs/llm-layer/m5-context-assembly.md §5.1）：作者定义本世界的发帖形态词汇表，
 * 每类含篇幅档分布与配图倾向。两层结构同下行桥：
 *   全局默认 data/global-config/post-forms.json（入 git）
 * + 角色覆盖 data/worlds/<id>/post-form-overrides.json[handle]（稀疏，逐类别逐字段覆盖）
 *
 * 消费分档（§5.2 / §5.3）：
 * - 纯 LLM **不吃**本注册表的抽样——形态由人设文字、自我时间线与生活线语境塑形，类别名只作人设描述的词汇参考；
 * - 半 LLM 及批量池化由引擎按此分布**种子化抽样**出本次形态指令（类别 + 篇幅档 + 配图张数），
 *   类别与篇幅进 RP 任务块，配图张数经媒体工具注入闸执行；随机性由引擎持有，LLM 不掷骰子。
 */

export interface PostFormCategory {
  /** 抽样权重（0 = 不用此类别；角色覆盖可置 0 禁用）。 */
  weight: number;
  /** 写给措辞方看的类别说明（进任务块的人话，不是内部代号）。 */
  desc: string;
  /** 篇幅档 → 权重。档名即写进任务块的人话（如「一句话」「短段」「成段长文」）。 */
  length: Record<string, number>;
  /** 配图概率 0–1（命中才给措辞方注入媒体工具）。 */
  mediaProb: number;
  /** 配图张数区间 [min, max]（命中配图时在区间内均匀取整）。 */
  mediaCount: [number, number];
  /** 媒体形态（缺省=图片；'video' = 视频帖，命中时措辞方拿到的是视频搜索工具）。 */
  mediaKind?: 'video';
}

/** 全局注册表：类别名 → 定义。 */
export type PostFormsConfig = Record<string, PostFormCategory>;

/**
 * 角色覆盖：handle → 类别名 → 部分字段覆盖（并入全局同名类别；
 * 覆盖里出现全局没有的类别名时须给全字段，视为该角色的专属类别）。
 */
export type PostFormOverrides = Record<string, Record<string, Partial<PostFormCategory>>>;
