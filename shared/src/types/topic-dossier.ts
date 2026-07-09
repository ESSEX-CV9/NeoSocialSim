import type { InventoryStance } from './inventory.js';

/**
 * 话题档案（docs/m5-topic-dossier.md）：一个话题配的全部创作资料，供批量写手当背景知识。
 * 存放：一个话题一个文件夹 `data/worlds/<id>/topics/<话题名>/`——`dossier.json`（本类型）
 * + `fewshot.json`（话题例帖库，TopicFewshotRow[]）。两个文件由编辑器读写，作者不手写。
 * 除受众词外全部可选：没写的字段不进写手输入，写了多少喂多少。
 */

/** 大家常聊的角度：这个话题下反复出现的讨论角度，决定一批产出里各类帖子的分布。 */
export interface TopicAngle {
  /** 角度名（如「晒图」「求参数」）。 */
  name: string;
  /** 这个角度下大家一般怎么聊（一段说明）。 */
  desc: string;
  /** 大致比重（相对值，缺省 1）。 */
  weight?: number;
}

/** 典型看法：同一话题下不同人的看法与聊法。大多数话题的几种看法和平共处；对立是特例。 */
export interface TopicViewpoint {
  /** 看法名（如「参数党」「等等党」）。 */
  name: string;
  /** 写满的刻画：这么想的人怎么想、发帖什么口吻、爱说什么、绝不说什么、对别的看法什么态度。 */
  desc: string;
  /** 大致占比（相对值，缺省 1）：这话题下多少人是这种看法。 */
  weight?: number;
  /** 这种看法的人发帖允许用的态度标记（引擎闭集）；写手打标越出此集的产出引擎丢弃。 */
  stances: InventoryStance[];
}

/**
 * 作者指定某账号在本话题下的看法。指定过的账号不走圈子标签自动推断；
 * 即使标签与受众词对不上也算有资格（作者点名即资格）；排说话人名单时优先排入。
 */
export interface TopicPin {
  handle: string;
  /** 本话题几种看法里的一个看法名；null = 完全不聊这个话题。 */
  viewpoint: string | null;
}

/** 话题档案本体（dossier.json）。 */
export interface TopicDossier {
  /** 长期（一直有人聊，只有文件夹）/ 一时（随热点生灭，world.db topics 行按标题关联本档案）。 */
  lifespan: 'evergreen' | 'topical';
  /** 背景介绍：这话题是怎么回事、圈子什么状况、圈内人默认知道哪些事。写满的正文，长度不限。 */
  background?: string;
  /** 大家常聊的角度。 */
  angles?: TopicAngle[];
  /** 几种典型看法。 */
  viewpoints?: TopicViewpoint[];
  /** 圈子说话的习惯：黑话、梗、常用句式、称呼习惯（写给写手的写作材料）。 */
  voice?: string;
  /**
   * 受众词：这话题给带哪些圈子/兴趣标签的账号聊（与账号 factions/interests 同一套词汇，
   * 有交集才有资格进说话人名单）。缺省/空 = 谁都不能聊（显式列举先例）。
   */
  audience?: string[];
  /** 匹配用关键词：帖子文本出现这些词，引擎认为在聊这个话题（与「说话习惯」分工：这是引擎匹配信号）。 */
  keywords?: string[];
  /** 该话题产出的语言码（zh/en/ja/ko…）；缺省 = 世界默认语言。 */
  language?: string;
  /** 预写内容水位覆盖（缺省用 tuning inventory.watermark；回复不预生成故只有顶层帖水位）。 */
  watermark?: { standalone?: number };
  /** 作者指定的账号看法名单。 */
  pins?: TopicPin[];
}

/** 话题例帖库行（fewshot.json）：按角度或看法分组的典型帖子实例。 */
export interface TopicFewshotRow {
  /** 分组名（角度名或看法名）。 */
  group: string;
  /** 每条一帖。 */
  examples: string[];
}
