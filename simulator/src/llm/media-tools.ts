import type { LifeMediaRef } from '@socialsim/shared';
import type { ToolDefinition } from './types.js';
import type { ToolExecutor, ToolContext } from './tools.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { searchMedia, readLineMedia, attachMedia } from './tool-defs.js';
import { req } from '../systems/sm/util.js';

/**
 * RP 媒体工具三件（设计 docs/llm-layer/m5-context-assembly.md §6：一套实现、两档共用）：
 * search_media 关键字搜素材（主路）、read_line_media 读生活线关联素材（一致性锚）、attach_media 选定附件。
 *
 * 注入规则由调用方执行（§6.2 注入闸）：纯 LLM 的 RP 回合恒注入；半 LLM 仅当动作请求带 media 字段时注入，
 * 不注入即无从配图——能力边界=工具边界，不写"不要配图"式叮嘱。
 *
 * 编号约定：候选的 编号→URL/mediaId 映射在执行器侧（MediaSession）持有，LLM 只报编号 n——
 * 让它抄 2048 字长的原图 URL 必抄错（同 rp-round 的「帖 25」教训）。
 */

/** 一个媒体候选。lineId 存在时表示来自生活线素材：入库后把 mediaId 回写到该条目的引用上。 */
export interface MediaCandidate {
  n: number;
  /** 展示名（搜图结果的 title / 生活线素材的 note）。 */
  label: string;
  /** 来源（图源名，或「生活线素材」）。 */
  source: string;
  /** 未入库外链（attach 时经 from-url 下载入库）。 */
  url?: string;
  /** 已入库媒体 id（直接可挂帖）。 */
  mediaId?: string;
  lineId?: string;
}

/** 一轮内容生成的媒体会话：候选编号注册表（跨多次搜索累计）+ 已选附件。 */
export class MediaSession {
  private candidates = new Map<number, MediaCandidate>();
  private nextN = 1;
  readonly attachments: { mediaId: string; label: string }[] = [];

  register(c: Omit<MediaCandidate, 'n'>): MediaCandidate {
    const cand: MediaCandidate = { ...c, n: this.nextN++ };
    this.candidates.set(cand.n, cand);
    return cand;
  }

  get(n: number): MediaCandidate | undefined {
    return this.candidates.get(n);
  }

  attachedIds(): string[] {
    return this.attachments.map((a) => a.mediaId);
  }
}

/** 搜图原始候选 → 给 LLM 看的整形行（无会话场景用，如 CA 备料的参考图候选：编号只在本次结果内有效）。 */
export function shapeSearchResults(
  results: Array<{ title?: string; source?: string; width?: number; height?: number }>,
  limit: number,
): Array<{ n: number; title: string; source: string; size: string }> {
  return results.slice(0, limit).map((r, i) => ({
    n: i + 1,
    title: r.title || '（无题）',
    source: r.source ?? '?',
    size: r.width && r.height ? `${r.width}x${r.height}` : '?',
  }));
}

export function mediaToolDefs(): ToolDefinition[] {
  return [searchMedia, readLineMedia, attachMedia];
}

/**
 * 媒体工具执行器（部分执行器，由调用方并进自己的工具面）。
 * store/uid 供 read_line_media 与"入库回写生活线引用"；api 调用用 ToolContext 里的本人 token。
 */
export function createMediaToolExecutor(
  api: ApiClient,
  tuning: TuningService,
  session: MediaSession,
  opts: { store?: NpcStateStore; uid?: string },
): ToolExecutor {
  async function execute(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    try {
      switch (name) {
        case 'search_media': {
          const query = String(input.query ?? '').trim();
          if (!query) return JSON.stringify({ error: 'query 必填' });
          const { results } = await api.searchMedia(ctx.token, query, {
            ...(typeof input.source === 'string' && input.source ? { source: input.source } : {}),
            rating: req<string>(tuning, 'media.searchRating'),
          });
          const limit = req<number>(tuning, 'media.searchLimit');
          if (!results.length) return JSON.stringify({ results: [], note: '没搜到，可换关键词或换图源再试' });
          const shaped = results.slice(0, limit).map((r: { url: string; title?: string; source?: string; width?: number; height?: number }) => {
            const cand = session.register({
              label: r.title || '（无题）',
              source: r.source ?? '?',
              url: r.url,
            });
            return {
              n: cand.n,
              title: cand.label,
              source: cand.source,
              size: r.width && r.height ? `${r.width}x${r.height}` : '?',
            };
          });
          return JSON.stringify(shaped);
        }
        case 'read_line_media': {
          if (!opts.store || !opts.uid) return JSON.stringify({ note: '当前没有生活线素材可读' });
          const lines = opts.store
            .listLifeLines(opts.uid, { includeArchived: true })
            .filter((l) => l.media?.length);
          if (!lines.length) return JSON.stringify({ note: '你的生活线上还没挂过素材' });
          const shaped = lines.map((l) => ({
            line: `${l.title}${l.archived ? '（已完结）' : ''}`,
            items: (l.media ?? []).map((m) => {
              const cand = session.register({
                label: m.note || l.title,
                source: '生活线素材',
                ...(m.url ? { url: m.url } : {}),
                ...(m.mediaId ? { mediaId: m.mediaId } : {}),
                lineId: l.id,
              });
              return { n: cand.n, title: cand.label };
            }),
          }));
          return JSON.stringify(shaped);
        }
        case 'attach_media': {
          const ns = Array.isArray(input.ns) ? (input.ns as unknown[]).map(Number).filter(Number.isFinite) : [];
          if (!ns.length) return JSON.stringify({ error: 'ns 必填（候选编号列表）' });
          const cap = req<number>(tuning, 'media.maxAttachments');
          if (session.attachments.length + ns.length > cap) {
            return JSON.stringify({ error: `附件最多 ${cap} 个（已选 ${session.attachments.length}）` });
          }
          const attached: Array<{ n: number; title: string }> = [];
          const failed: Array<{ n: number; error: string }> = [];
          for (const n of ns) {
            const cand = session.get(n);
            if (!cand) {
              failed.push({ n, error: '没有这个编号——先用 search_media / read_line_media 拿候选' });
              continue;
            }
            try {
              let mediaId = cand.mediaId;
              if (!mediaId) {
                if (!cand.url) throw new Error('该候选没有可入库的 URL');
                const mv = await api.mediaFromUrl(ctx.token, cand.url, cand.source);
                mediaId = String(mv.id);
                cand.mediaId = mediaId;
                // 生活线素材：入库后回写 mediaId，一致性锚从此稳定指向库内媒体
                if (cand.lineId && opts.store && opts.uid) {
                  writeBackLineMediaId(opts.store, opts.uid, cand.lineId, cand.url, mediaId);
                }
              }
              if (session.attachments.some((a) => a.mediaId === mediaId)) {
                failed.push({ n, error: '已经选过这个素材了' });
                continue;
              }
              session.attachments.push({ mediaId, label: cand.label });
              attached.push({ n, title: cand.label });
            } catch (err) {
              failed.push({ n, error: String(err) });
            }
          }
          return JSON.stringify({
            attached,
            ...(failed.length ? { failed } : {}),
            total: session.attachments.length,
            note: attached.length ? '发出时这些附件会随帖带出' : '一个都没选上——可换素材再试，或直接纯文本发',
          });
        }
        default:
          return JSON.stringify({ error: `Unknown tool: ${name}` });
      }
    } catch (err) {
      return JSON.stringify({ error: String(err) });
    }
  }

  return { definitions: mediaToolDefs(), execute };
}

/** 把入库得到的 mediaId 回写到生活线条目里匹配该 url 的素材引用上。 */
function writeBackLineMediaId(store: NpcStateStore, uid: string, lineId: string, url: string, mediaId: string): void {
  const line = store.listLifeLines(uid, { includeArchived: true }).find((l) => l.id === lineId);
  if (!line?.media) return;
  const media: LifeMediaRef[] = line.media.map((m) => (m.url === url && !m.mediaId ? { ...m, mediaId } : m));
  store.upsertLifeLine(uid, { ...line, media });
}
