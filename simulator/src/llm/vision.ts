import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { req } from '../systems/sm/util.js';
import type { LlmResolver } from './registry.js';
import type { ContentBlock, LlmImage } from './types.js';
import { fetchImageAsBase64 } from './provider-util.js';
import { logger } from '../logger.js';

/**
 * 媒体视觉服务（设计 docs/llm-layer/m5-context-assembly.md §6.4 第 2/3 层）：
 * 用「图片描述」环节的看图模型给候选缩略图批量产一句结构化中文描述——喂给不能看图的写手选图，
 * 以及给已入库媒体沉淀 alt。环节可用性两道闸（模型带「能看图」标记 + captionEnabled）在 registry.resolve 内。
 *
 * 调用不进 LLMScheduler：caption 是已调度任务（RP 回合 / 生活线推演）内工具执行的子步骤，
 * 嵌套入队会在并发槽占满时互等死锁；超时与重试由 provider 参数层兜底。
 * 一切失败都静默降级（返回空/undefined）——选图退回元数据层，不阻塞发帖（§6.4 约束）。
 */

/** 待描述项：n=候选编号（回填 key），thumb=缩略图地址（相对路径=本站媒体，绝对地址=外站原链）。 */
export interface CaptionItem {
  n: number;
  thumb: string;
}

/**
 * 取单张缩略图字节：本站相对路径拼基址直取；外链先直连（进程出网代理见 net-proxy），
 * 失败退服务端预览代理——该代理只收防盗链白名单站点（pixiv 等），正是直连会 403 的那批，
 * 与前端 `<img>` 直连失败回退代理的行为同构。
 */
async function fetchThumb(api: ApiClient, thumb: string): Promise<{ mimeType: string; data: string }> {
  if (!/^https?:\/\//.test(thumb)) return fetchImageAsBase64(api.absoluteUrl(thumb));
  try {
    return await fetchImageAsBase64(thumb);
  } catch {
    return await fetchImageAsBase64(api.previewProxyUrl(thumb));
  }
}

/**
 * 批量取回缩略图字节转 base64（caption 与直接看图共用；直传不依赖 vision 环节故独立导出）。
 * 一律转 base64 而非传 URL：本站地址远端 API 够不着，外链有防盗链——由模拟器取到字节再交模型。
 * 单图失败跳过。
 */
export async function fetchThumbImages(
  api: ApiClient,
  items: CaptionItem[],
): Promise<Array<{ n: number; img: LlmImage }>> {
  const fetched = await Promise.allSettled(
    items.map(async (it) => ({ n: it.n, img: await fetchThumb(api, it.thumb) })),
  );
  const ok: Array<{ n: number; img: LlmImage }> = [];
  for (const r of fetched) if (r.status === 'fulfilled') ok.push(r.value);
  return ok;
}

const CAPTION_PROMPT =
  '你会看到若干张编号的图片。给每张写一句简短的中文描述，依次说清：图里是什么；是实拍照片还是渲染图/二次元插画；' +
  '是否广告图或带明显文字大字；（如果是物件/作品）看着是成品还是制作过程。' +
  '每张图输出一行，格式「编号|描述」，编号是图前标注的数字。不要输出别的。';

export class MediaVision {
  constructor(
    private llm: LlmResolver,
    private api: ApiClient,
    private tuning: TuningService,
  ) {}

  /** 图片描述环节当前可用（看图模型已选、带能看图标记、captionEnabled 开）。 */
  enabled(): boolean {
    return this.llm.resolve('vision') !== null;
  }

  /**
   * 批量描述：一次调用带全部编号缩略图，返回 编号→描述。
   * 单图取回失败跳过该图；整体失败返回空 Map（调用方按第 1 层元数据继续）。
   */
  async captionBatch(items: CaptionItem[]): Promise<Map<number, string>> {
    const v = this.llm.resolve('vision');
    if (!v || !items.length) return new Map();

    const ok = await fetchThumbImages(this.api, items);
    if (!ok.length) return new Map();

    const blocks: ContentBlock[] = [];
    for (const { n, img } of ok) {
      blocks.push({ type: 'text', text: `【图 ${n}】` });
      blocks.push({ type: 'image', image: img });
    }
    try {
      const res = await v.provider.chat({
        system: CAPTION_PROMPT,
        messages: [{ role: 'user', content: blocks }],
        model: v.model,
        maxTokens: req<number>(this.tuning, 'media.captionMaxTokens'),
      });
      const text = res.content
        .filter((b): b is ContentBlock & { type: 'text' } => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const out = new Map<number, string>();
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*(\d+)\s*[|｜:：]\s*(.+)$/);
        if (m) out.set(Number(m[1]), m[2]!.trim());
      }
      return out;
    } catch (err) {
      logger.warn(`[Vision] 批量图片描述失败（退回元数据选图）：${String(err)}`);
      return new Map();
    }
  }

  /** 单图描述（alt 沉淀用）。失败返回 undefined。 */
  async captionOne(thumb: string): Promise<string | undefined> {
    const map = await this.captionBatch([{ n: 1, thumb }]);
    return map.get(1);
  }

  /**
   * alt 沉淀（§6.4 第 3 层）：给刚入库/刚关联生活线且尚无 alt 的媒体看一次图、写回 alt。
   * caption 已有现成描述时直接沉淀不再看图（同图只看一次）。静默容错。
   */
  async sedimentAlt(token: string, mediaId: string, thumb: string, readyCaption?: string): Promise<void> {
    if (!this.enabled()) return;
    try {
      const desc = readyCaption ?? (await this.captionOne(thumb));
      if (desc) await this.api.updateMediaAlt(token, mediaId, desc);
    } catch (err) {
      logger.warn(`[Vision] alt 沉淀失败 media#${mediaId}：${String(err)}`);
    }
  }
}
