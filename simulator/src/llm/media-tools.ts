import type { LifeMediaRef } from '@socialsim/shared';
import type { ToolDefinition } from './types.js';
import type { ToolExecutor, ToolContext, ToolResult } from './tools.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { searchMedia, searchVideo, readLineMedia, attachMedia } from './tool-defs.js';
import { fetchThumbImages, type MediaVision } from './vision.js';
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
 *
 * 选图质量四层（§6.4）：①源 tag/描述随候选整形透传；②vision 给候选缩略图批量产中文描述（captionEnabled）；
 * ③已入库媒体先读 alt、没有才看图并写回（同图只看一次；搜图候选是过路的，描述用完即弃）；
 * ④directVision 开且写手能看图时，工具结果直接携带候选缩略图。②③④任一不可用都退回①，不阻塞发帖。
 */

/** 一个媒体候选。lineId 存在时表示来自生活线素材：入库后把 mediaId 回写到该条目的引用上。 */
export interface MediaCandidate {
  n: number;
  /** 视频候选（search_video 产）：url 是视频页面地址，attach 时经 /api/video/ingest 引入（嵌入卡或下载入库）。缺省=图片。 */
  kind?: 'video';
  /** 视频时长展示串（如 03:25）。 */
  duration?: string;
  /** 展示名（搜图结果的 title / 生活线素材的 note）。 */
  label: string;
  /** 来源（图源名，或「生活线素材」）。 */
  source: string;
  /** 未入库外链（attach 时经 from-url 下载入库）。 */
  url?: string;
  /** 已入库媒体 id（直接可挂帖）。 */
  mediaId?: string;
  lineId?: string;
  /** 缩略图地址（vision 看图与直传附图取字节用；外链原样、本站相对路径）。 */
  preview?: string;
  /** 尺寸展示串（如 1200x800）。 */
  size?: string;
  /** 源侧标签（§6.4 第 1 层透传）。 */
  tags?: string[];
  /** 源侧文字描述（pinterest description / pexels alt 等）。 */
  description?: string;
  /** 已入库媒体的沉淀描述（社交站媒体表 alt）。 */
  alt?: string;
  /** 本轮 vision 产的描述（搜图候选是过路的，用完即弃不沉淀）。 */
  caption?: string;
}

/** 一轮内容生成的媒体会话：候选编号注册表（跨多次搜索累计）+ 已选附件。 */
export class MediaSession {
  private candidates = new Map<number, MediaCandidate>();
  private nextN = 1;
  readonly attachments: { mediaId: string; label: string }[] = [];
  /** 已选定的嵌入视频链接（发出时附在正文末尾，网站渲染成播放卡片；一帖至多一段）。 */
  readonly embedUrls: string[] = [];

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

/** 候选 → 给 LLM 看的整形行。desc 取厚者优先：沉淀 alt > 本轮 caption > 源侧描述。 */
function shapeRow(c: MediaCandidate, tagLimit: number): Record<string, unknown> {
  const desc = c.alt ?? c.caption ?? c.description;
  return {
    n: c.n,
    title: c.label || '（无题）',
    source: c.source,
    ...(c.size ? { size: c.size } : {}),
    ...(c.tags?.length ? { tags: c.tags.slice(0, tagLimit) } : {}),
    ...(desc ? { desc } : {}),
  };
}

/** 搜图原始候选的公共字段（api.searchMedia 的 results 元素）。 */
interface RawSearchResult {
  url?: string;
  preview?: string;
  title?: string;
  source?: string;
  width?: number;
  height?: number;
  tags?: string[];
  description?: string;
}

/** 搜图原始候选 → 给 LLM 看的整形行（无会话场景用，如 CA 备料的参考图候选：编号只在本次结果内有效）。 */
export function shapeSearchResults(
  results: RawSearchResult[],
  limit: number,
  tagLimit = 10,
): Array<Record<string, unknown>> {
  return results.slice(0, limit).map((r, i) => ({
    n: i + 1,
    title: r.title || '（无题）',
    source: r.source ?? '?',
    size: r.width && r.height ? `${r.width}x${r.height}` : '?',
    ...(r.tags?.length ? { tags: r.tags.slice(0, tagLimit) } : {}),
    ...(r.description ? { desc: r.description } : {}),
  }));
}

export function mediaToolDefs(includeVideo = false): ToolDefinition[] {
  return includeVideo ? [searchMedia, searchVideo, readLineMedia, attachMedia] : [searchMedia, readLineMedia, attachMedia];
}

/** 把已选的嵌入视频链接附到正文末尾（链接卡由网站渲染；正文里已出现的不重复附）。提交链单点调用。 */
export function withEmbeds(text: string, session: MediaSession): string {
  const extra = session.embedUrls.filter((u) => !text.includes(u));
  return extra.length ? `${text}\n${extra.join('\n')}` : text;
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface MediaToolOptions {
  /** 生活线素材读写（read_line_media 与入库回写引用）。 */
  store?: NpcStateStore;
  uid?: string;
  /** 视觉服务（caption 批注 + alt 沉淀）；未传或环节不可用时退回元数据层。 */
  vision?: MediaVision;
  /** 直接看图（§6.4 第 4 层）：调用方按 media().directVision + 写手模型能看图 决定；开着时工具结果携带候选缩略图。 */
  directVision?: boolean;
  /** 视频工具（m5-behavior-parity §3）：纯 LLM 恒开；半 LLM 仅当本次形态抽中"视频帖"（注入闸 media.kind='video'）。 */
  includeVideo?: boolean;
}

/**
 * 媒体工具执行器（部分执行器，由调用方并进自己的工具面）。
 * api 调用用 ToolContext 里的本人 token。
 */
export function createMediaToolExecutor(
  api: ApiClient,
  tuning: TuningService,
  session: MediaSession,
  opts: MediaToolOptions,
): ToolExecutor {
  /** 给一批候选补 caption（vision 可用时；已有 alt/caption 的跳过）。失败静默退回元数据。 */
  async function captionCandidates(cands: MediaCandidate[]): Promise<void> {
    if (!opts.vision?.enabled()) return;
    const need = cands.filter((c) => c.preview && !c.alt && !c.caption);
    if (!need.length) return;
    const map = await opts.vision.captionBatch(need.map((c) => ({ n: c.n, thumb: c.preview! })));
    for (const c of need) {
      const d = map.get(c.n);
      if (d) c.caption = d;
    }
  }

  /** 直传附图（directVision）：取这批候选的缩略图字节，随工具结果带出；附一行编号对照防错位。 */
  async function withThumbs(content: string, cands: MediaCandidate[]): Promise<ToolResult> {
    if (!opts.directVision) return content;
    const items = cands.filter((c) => c.preview).map((c) => ({ n: c.n, thumb: c.preview! }));
    const imgs = await fetchThumbImages(api, items);
    if (!imgs.length) return content;
    const order = imgs.map((i) => i.n).join('、');
    return {
      content: `${content}\n（附缩略图 ${imgs.length} 张，按候选编号顺序：${order}）`,
      images: imgs.map((i) => i.img),
    };
  }

  async function execute(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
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
          const cands = (results as RawSearchResult[]).slice(0, limit).map((r) =>
            session.register({
              label: r.title || '（无题）',
              source: r.source ?? '?',
              ...(r.url ? { url: r.url } : {}),
              ...(r.preview ? { preview: r.preview } : {}),
              ...(r.width && r.height ? { size: `${r.width}x${r.height}` } : {}),
              ...(r.tags?.length ? { tags: r.tags } : {}),
              ...(r.description ? { description: r.description } : {}),
            }),
          );
          await captionCandidates(cands);
          const tagLimit = req<number>(tuning, 'media.tagsPerCandidate');
          return withThumbs(JSON.stringify(cands.map((c) => shapeRow(c, tagLimit))), cands);
        }
        case 'search_video': {
          const query = String(input.query ?? '').trim();
          if (!query) return JSON.stringify({ error: 'query 必填' });
          let results: Array<{ url?: string; title?: string; thumbnail?: string | null; durationMs?: number | null; source?: string; uploader?: string }>;
          try {
            results = ((await api.videoSearch(ctx.token, query, typeof input.source === 'string' && input.source ? input.source : undefined)).results ?? []);
          } catch (err) {
            // yt-dlp 未装等：老实报不可用，不阻塞发帖（工具在面上但诚实报状态）
            return JSON.stringify({ error: `视频搜索当前不可用（${String(err)}）——可换关键词再试，或不带视频发` });
          }
          const limit = req<number>(tuning, 'media.searchLimit');
          if (!results.length) return JSON.stringify({ results: [], note: '没搜到，可换关键词或换源再试' });
          const cands = results.slice(0, limit).filter((r) => r.url).map((r) =>
            session.register({
              kind: 'video',
              label: r.title || '（无题）',
              source: r.source ?? '?',
              url: r.url!,
              ...(r.thumbnail ? { preview: r.thumbnail } : {}),
              ...(typeof r.durationMs === 'number' && r.durationMs > 0 ? { duration: fmtDuration(r.durationMs) } : {}),
            }),
          );
          return JSON.stringify(cands.map((c) => ({
            n: c.n,
            kind: 'video',
            title: c.label,
            source: c.source,
            ...(c.duration ? { duration: c.duration } : {}),
          })));
        }
        case 'read_line_media': {
          if (!opts.store || !opts.uid) return JSON.stringify({ note: '当前没有生活线素材可读' });
          const lines = opts.store
            .listLifeLines(opts.uid, { includeArchived: true })
            .filter((l) => l.media?.length);
          if (!lines.length) return JSON.stringify({ note: '你的生活线上还没挂过素材' });
          const all: MediaCandidate[] = [];
          const grouped = await Promise.all(
            lines.map(async (l) => ({
              line: `${l.title}${l.archived ? '（已完结）' : ''}`,
              cands: await Promise.all(
                (l.media ?? []).map(async (m) => {
                  // 已入库素材读库内视图：alt（沉淀描述）与文件地址（缩略图）
                  let alt: string | undefined;
                  let preview = m.url;
                  if (m.mediaId) {
                    try {
                      const mv = await api.getMedia(ctx.token, m.mediaId);
                      if (mv.alt) alt = mv.alt;
                      preview = mv.url;
                    } catch {
                      // 读不到视图不阻塞：退回引用上的信息
                    }
                  }
                  const cand = session.register({
                    label: m.note || l.title,
                    source: '生活线素材',
                    ...(m.url ? { url: m.url } : {}),
                    ...(m.mediaId ? { mediaId: m.mediaId } : {}),
                    ...(preview ? { preview } : {}),
                    ...(alt ? { alt } : {}),
                    lineId: l.id,
                  });
                  all.push(cand);
                  return cand;
                }),
              ),
            })),
          );
          await captionCandidates(all);
          // 已入库且刚看的图把描述写回 alt（同图只看一次）；过路外链素材等入库时再沉淀
          for (const c of all) {
            if (c.mediaId && !c.alt && c.caption) {
              void opts.vision?.sedimentAlt(ctx.token, c.mediaId, c.preview ?? '', c.caption);
              c.alt = c.caption;
            }
          }
          const tagLimit = req<number>(tuning, 'media.tagsPerCandidate');
          const shaped = grouped.map((g) => ({
            line: g.line,
            items: g.cands.map((c) => {
              const row = shapeRow(c, tagLimit);
              delete row.source; // 组内已注明是生活线素材
              delete row.size;
              return row;
            }),
          }));
          return withThumbs(JSON.stringify(shaped), all);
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
            // 视频候选（m5-behavior-parity §3）：选中即引入——嵌入站回链接卡（附正文末尾）、其余下载入库（异步任务，等到点或放弃）。
            if (cand.kind === 'video' && !cand.mediaId) {
              try {
                const r = await api.videoIngest(ctx.token, cand.url ?? '', 'auto');
                if (r.embed?.embedUrl) {
                  if (session.embedUrls.includes(r.embed.embedUrl)) {
                    failed.push({ n, error: '已经选过这段视频了' });
                  } else if (session.embedUrls.length >= 1) {
                    failed.push({ n, error: '视频链接卡一帖一段就够——正文里已有一段' });
                  } else {
                    session.embedUrls.push(r.embed.embedUrl);
                    attached.push({ n, title: `${cand.label}（链接卡，发出时附在正文末尾）` });
                  }
                  continue;
                }
                if (!r.task?.id) throw new Error('引入未建任务');
                const deadline = Date.now() + req<number>(tuning, 'media.videoIngestTimeoutMs');
                const pollMs = req<number>(tuning, 'media.videoPollIntervalMs');
                let mediaId: string | undefined;
                let lastErr = '';
                while (Date.now() < deadline) {
                  await sleep(pollMs);
                  const { task } = await api.videoTask(ctx.token, r.task.id);
                  if (task.status === 'done' && task.media) { mediaId = String(task.media.id); break; }
                  if (task.status === 'error' || task.status === 'canceled') { lastErr = task.errorMessage ?? task.status; break; }
                }
                if (!mediaId) {
                  failed.push({ n, error: lastErr ? `视频下载失败：${lastErr}` : '视频下载超时——换一段或不带视频发' });
                  continue;
                }
                cand.mediaId = mediaId;
                if (session.attachments.some((a) => a.mediaId === mediaId)) {
                  failed.push({ n, error: '已经选过这个素材了' });
                  continue;
                }
                session.attachments.push({ mediaId, label: cand.label });
                attached.push({ n, title: cand.label });
              } catch (err) {
                failed.push({ n, error: String(err) });
              }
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
                // alt 沉淀（§6.4 第 3 层，时机=入库）：本轮已看过的用现成 caption，否则看一次；不阻塞挂载
                if (!mv.alt && opts.vision?.enabled()) {
                  void opts.vision.sedimentAlt(ctx.token, mediaId, cand.preview ?? mv.url, cand.caption);
                }
              } else if (!cand.alt && cand.caption) {
                // 已入库但还没 alt、本轮又恰好看过：顺手沉淀（纯 PATCH，不再看图）
                void opts.vision?.sedimentAlt(ctx.token, mediaId, cand.preview ?? '', cand.caption);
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

  return { definitions: mediaToolDefs(opts.includeVideo === true), execute };
}

/** 把入库得到的 mediaId 回写到生活线条目里匹配该 url 的素材引用上。 */
function writeBackLineMediaId(store: NpcStateStore, uid: string, lineId: string, url: string, mediaId: string): void {
  const line = store.listLifeLines(uid, { includeArchived: true }).find((l) => l.id === lineId);
  if (!line?.media) return;
  const media: LifeMediaRef[] = line.media.map((m) => (m.url === url && !m.mediaId ? { ...m, mediaId } : m));
  store.upsertLifeLine(uid, { ...line, media });
}
