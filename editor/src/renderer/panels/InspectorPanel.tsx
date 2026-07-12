import { useEffect, useState } from 'react';
import { Chip, IconButton, useI18n, type ChipTone } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import type { PostView, StoredSimTraceEvent } from '@socialsim/shared';
import { useSelectedBlock, setSelectedBlock, useSelectedStory } from '../state/selection.js';
import type { TimelineBlock, PostBlock, LikeBlock, RepostBlock, FollowBlock } from './timeline-model.js';
import { formatSimTime } from './trace-meta.js';
import { Avatar } from './Avatar.js';
import { StoryInspector } from './story-inspector.js';

/**
 * 检视器：展示当前选中块的详情。
 * 帖子块→帖子预览；赞/转块→互动者 + 被作用帖预览；关注块→关注者 + 被关注者。
 * 帖子/赞/转块下附**决策轨迹"为什么"**（T.4）：若该动作是模拟器做的，按 postId / (actor+目标帖+动作)
 * 关联 sim-trace.db 的轨迹，展示意图/形态/池/配图原因等决策依据；真人或种子内容无轨迹。
 * 剧情维度的选中（旁白/生活线/意向）走 StoryInspector：就地显示并直接编辑，不弹窗。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n；数据逻辑复用。
 */

/** 强调色胶囊（顶层帖/生活线等）：Chip 无 accent 语气，用令牌任意值覆盖。 */
const accentChip = 'text-(--accent) border-transparent bg-[color-mix(in_oklab,var(--accent)_14%,transparent)]';

/** 时间窗兜底半宽：老数据无 postId 时按 simTime≈createdAt 取最接近的轨迹。 */
const TRACE_FALLBACK_WINDOW_MS = 5 * 60_000;

/**
 * 按选中块关联其决策轨迹（模拟器产出才有）：
 * - 帖子块：先按产出帖 postId 精确匹配（本特性上线后模拟器产出的帖）；匹配不到则兜底按
 *   账号+动作+时间窗取最接近的一条（兼容上线前无 postId 的老轨迹）。
 * - 赞/转块：按 账号+目标帖+动作 精确匹配（无需 postId，老数据亦可）。
 * - 关注块：trace 未记被关注者，无从关联，不查。
 * 真人 / 种子内容本就没有轨迹，返回 null。
 */
function useBlockTrace(block: TimelineBlock | null): { trace: StoredSimTraceEvent | null; loading: boolean } {
  const [trace, setTrace] = useState<StoredSimTraceEvent | null>(null);
  const [loading, setLoading] = useState(false);

  // 稳定 key：选中块不变则不重复查（关注块 / 无块为空 key）。
  let key = '';
  if (block && block.kind === 'post') key = `post:${block.post.id}:${block.action}:${block.entity}:${block.time}`;
  else if (block && (block.kind === 'like' || block.kind === 'repost')) key = `${block.kind}:${block.entity}:${block.post.id}`;

  useEffect(() => {
    if (!key || !block) {
      setTrace(null);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setTrace(null);
    const backend = window.editor.backendUrl;
    const enc = encodeURIComponent;
    async function fetchEvents(qs: string): Promise<StoredSimTraceEvent[]> {
      const r = await fetch(`${backend}/api/trace?${qs}`);
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { events?: StoredSimTraceEvent[] };
      return j.events ?? [];
    }
    void (async () => {
      try {
        let ev: StoredSimTraceEvent | null = null;
        if (block.kind === 'post') {
          const pid = String(block.post.id);
          ev = (await fetchEvents(`postId=${enc(pid)}&limit=1`))[0] ?? null;
          if (!ev) {
            // 兜底：无 postId 的老轨迹按 账号+动作+时间窗 取 simTime 最接近本帖 createdAt 的一条。
            const list = await fetchEvents(
              `entity=${enc(block.entity)}&action=${block.action}` +
                `&from=${Math.round(block.time - TRACE_FALLBACK_WINDOW_MS)}` +
                `&to=${Math.round(block.time + TRACE_FALLBACK_WINDOW_MS)}`,
            );
            ev = list.reduce<StoredSimTraceEvent | null>((best, e) => {
              if (e.postId && e.postId !== pid) return best; // 已带 postId 但非本帖：是邻近帖，跳过
              if (!best) return e;
              return Math.abs(e.simTime - block.time) < Math.abs(best.simTime - block.time) ? e : best;
            }, null);
          }
        } else if (block.kind === 'like' || block.kind === 'repost') {
          ev =
            (await fetchEvents(
              `entity=${enc(block.entity)}&targetPostId=${enc(String(block.post.id))}&action=${block.kind}&limit=1`,
            ))[0] ?? null;
        }
        if (alive) setTrace(ev);
      } catch {
        if (alive) setTrace(null);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { trace, loading };
}
export function InspectorPanel(_props: PanelProps) {
  const { t } = useI18n();
  const block = useSelectedBlock();
  const storySel = useSelectedStory();
  const { trace, loading } = useBlockTrace(block);

  if (storySel) return <StoryInspector sel={storySel} />;

  if (!block) {
    return (
      <div className="p-4 text-sm text-(--text-dim)">
        <p>{t('inspector.empty')}</p>
      </div>
    );
  }

  // 排程帖块不进检视器（在时间轴上直接点击编辑），此处仅为类型收敛兜底。
  if (block.kind === 'scheduled') {
    return <div className="p-4 text-sm text-(--text-dim)"><p>{t('inspector.scheduledHint')}</p></div>;
  }

  const pill = blockPill(block);
  const title = block.kind === 'follow' ? t('inspector.title.follow') : t('inspector.title.post', { id: block.post.id });
  return (
    <div className="text-xs text-(--text) overflow-y-auto h-full">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <Chip tone={pill.tone} className={pill.accent ? accentChip : undefined}>{t(pill.key)}</Chip>
        <b className="text-[13px]">{title}</b>
        <IconButton icon="ri-close-line" className="ml-auto" onClick={() => setSelectedBlock(null)} title={t('inspector.clearSelection')} />
      </div>
      {block.kind === 'post' && <PostDetail block={block} />}
      {block.kind === 'like' && <ActorPostDetail block={block} verb={t('inspector.verb.liked')} />}
      {block.kind === 'repost' && <ActorPostDetail block={block} verb={t('inspector.verb.reposted')} />}
      {block.kind === 'follow' && <FollowDetail block={block} />}
      {block.kind !== 'follow' && <TraceWhy trace={trace} loading={loading} />}
    </div>
  );
}

function PostDetail({ block }: { block: PostBlock }) {
  const { t } = useI18n();
  const p = block.post;
  const formKey = block.action === 'post' ? 'inspector.form.post' : block.action === 'reply' ? 'inspector.form.reply' : 'inspector.form.quote';
  return (
    <>
      <PostCard post={p} />
      <Field k={t('inspector.field.author')}>{p.author.displayName} · @{p.author.handle}</Field>
      <Field k={t('inspector.field.postedAt')}><span className="font-mono">{formatSimTime(block.time)}</span></Field>
      <Field k={t('inspector.field.form')}>{t(formKey)}</Field>
      {p.replyToId != null && <Field k={t('inspector.field.replyTo')}><span className="font-mono">#{p.replyToId}</span></Field>}
      {p.quoteOfId != null && <Field k={t('inspector.field.quoteOf')}><span className="font-mono">#{p.quoteOfId}</span></Field>}
      <Field k={t('inspector.field.postId')}><span className="font-mono">#{p.id}</span></Field>
      {/* 原帖内容：回复→被回复帖；引用→被引用帖。拉取并展示其正文，而非只给一个 id。 */}
      {p.replyToId != null && <RelatedPost id={p.replyToId} label={t('inspector.related.reply')} icon="ri-reply-line" />}
      {p.quoteOfId != null && <RelatedPost id={p.quoteOfId} label={t('inspector.related.quote')} icon="ri-double-quotes-l" />}
    </>
  );
}

/** 按 id 拉取并展示一条原帖（被回复 / 被引用帖）的内容。 */
function RelatedPost({ id, label, icon }: { id: number; label: string; icon: string }) {
  const { t } = useI18n();
  const [post, setPost] = useState<PostView | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'gone'>('loading');
  useEffect(() => {
    let alive = true;
    setState('loading');
    setPost(null);
    const backend = window.editor.backendUrl;
    void (async () => {
      try {
        const r = await fetch(`${backend}/api/posts/${id}`);
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { post?: PostView };
        if (!alive) return;
        if (j.post && !j.post.deleted) {
          setPost(j.post);
          setState('ok');
        } else {
          setState('gone'); // 已删除返墓碑 / 取不到
        }
      } catch {
        if (alive) setState('gone');
      }
    })();
    return () => {
      alive = false;
    };
  }, [id]);

  return (
    <div className="mt-1">
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <i className={`${icon} text-(--accent)`} />
        <b className="text-[12px]">{label}</b>
        <span className="text-(--text-dim) font-mono ml-auto">#{id}</span>
      </div>
      {state === 'loading' ? (
        <p className="px-3 py-2 text-(--text-dim)">{t('inspector.loading')}</p>
      ) : state === 'gone' || !post ? (
        <p className="px-3 py-2 text-(--text-dim)">{t('inspector.related.gone')}</p>
      ) : (
        <PostCard post={post} />
      )}
    </div>
  );
}

function ActorPostDetail({ block, verb }: { block: LikeBlock | RepostBlock; verb: string }) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex items-center gap-1.5 px-3 pt-3 text-(--text-dim)">
        <i className={block.kind === 'like' ? 'ri-heart-line' : 'ri-repeat-line'} />
        <Avatar handle={block.entity} name={block.actorName} size={16} />
        <span className="text-(--text)">{block.actorName}</span> {verb}
      </div>
      <PostCard post={block.post} />
      <Field k={block.kind === 'like' ? t('inspector.field.liker') : t('inspector.field.reposter')}>{block.actorName} · @{block.entity}</Field>
      <Field k={block.kind === 'like' ? t('inspector.field.likedAt') : t('inspector.field.repostedAt')}><span className="font-mono">{formatSimTime(block.time)}</span></Field>
      <Field k={t('inspector.field.origAuthor')}>{block.post.author.displayName} · @{block.post.author.handle}</Field>
      <Field k={t('inspector.field.origPostId')}><span className="font-mono">#{block.post.id}</span></Field>
    </>
  );
}

/**
 * 决策轨迹「为什么」增强层（T.4）：展示该动作的决策依据。
 * 模拟器产出的帖/赞/转才有轨迹；真人或种子内容、或模拟器在本特性前发的内容显示"无轨迹"。
 */
function TraceWhy({ trace, loading }: { trace: StoredSimTraceEvent | null; loading: boolean }) {
  const { t } = useI18n();
  return (
    <div className="mt-1">
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md">
        <i className="ri-flow-chart text-(--accent)" />
        <b className="text-[12px]">{t('inspector.trace.title')}</b>
      </div>
      {loading ? (
        <p className="px-3 py-2 text-(--text-dim)">{t('inspector.loading')}</p>
      ) : !trace ? (
        <p className="px-3 py-2 text-(--text-dim)">{t('inspector.trace.none')}</p>
      ) : (
        <>
          <Field k={t('inspector.field.action')}>{t(`inspector.action.${trace.action}`)}</Field>
          {trace.intent && <Field k={t('inspector.field.intent')}>{trace.intent}</Field>}
          {trace.activityState && <Field k={t('inspector.field.activityState')}>{trace.activityState}</Field>}
          {trace.shape && <Field k={t('inspector.field.shape')}>{trace.shape}</Field>}
          {trace.poolId && <Field k={t('inspector.field.pool')}><span className="font-mono">{trace.poolId}</span></Field>}
          {trace.entryId && <Field k={t('inspector.field.entry')}><span className="font-mono">{trace.entryId}</span></Field>}
          <Field k={t('inspector.field.media')}>{trace.mediaAttached ? trace.mediaReason || t('inspector.yes') : t('inspector.no')}</Field>
          <Field k={t('inspector.field.worldTime')}><span className="font-mono">{formatSimTime(trace.simTime)}</span></Field>
          <Field k={t('inspector.field.realTime')}><span className="font-mono">{formatSimTime(trace.at)}</span></Field>
        </>
      )}
    </div>
  );
}

function FollowDetail({ block }: { block: FollowBlock }) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-3 border-b border-(--border)">
        <Avatar handle={block.entity} name={block.actorName} size={20} />
        <span className="font-semibold">{block.actorName}</span>
        <i className="ri-arrow-right-line text-(--text-dim)" /> {t('inspector.follow.followedVerb')}
        <Avatar handle={block.target.handle} name={block.target.displayName} size={20} />
        <span className="font-semibold">{block.target.displayName}</span>
      </div>
      <Field k={t('inspector.field.follower')}>{block.actorName} · @{block.entity}</Field>
      <Field k={t('inspector.field.followee')}>{block.target.displayName} · @{block.target.handle}</Field>
      <Field k={t('inspector.field.followedAt')}><span className="font-mono">{formatSimTime(block.time)}</span></Field>
    </>
  );
}

function PostCard({ post: p }: { post: PostView }) {
  const { t } = useI18n();
  return (
    <div className="m-3 px-3 py-2.5 rounded-[10px] bg-(--surface) border border-(--border)">
      <div className="flex items-center gap-2">
        <Avatar handle={p.author.handle} name={p.author.displayName} size={22} />
        <span className="font-semibold truncate">{p.author.displayName}</span>
        <span className="text-(--text-dim) truncate">@{p.author.handle}</span>
      </div>
      <div className="mt-2 whitespace-pre-wrap wrap-break-word">
        {p.content || <span className="text-(--text-dim)">{t('inspector.post.noContent')}</span>}
      </div>
      {p.media.length > 0 && (
        <div className="mt-2 text-(--text-dim)"><i className="ri-image-line" /> {t('inspector.post.mediaCount', { n: p.media.length })}</div>
      )}
      <div className="mt-2 flex items-center gap-4 text-(--text-dim) text-[11px]">
        <span><i className="ri-heart-line" /> {p.likeCount}</span>
        <span><i className="ri-repeat-line" /> {p.repostCount}</span>
        <span><i className="ri-chat-1-line" /> {p.replyCount}</span>
        <span><i className="ri-double-quotes-l" /> {p.quoteCount}</span>
      </div>
    </div>
  );
}

function blockPill(b: TimelineBlock): { key: string; tone: ChipTone; accent?: boolean } {
  switch (b.kind) {
    case 'like': return { key: 'inspector.pill.like', tone: 'neutral' };
    case 'repost': return { key: 'inspector.pill.repost', tone: 'neutral' };
    case 'follow': return { key: 'inspector.pill.follow', tone: 'neutral' };
    case 'scheduled': return { key: 'inspector.pill.scheduled', tone: 'good' };
    default:
      return b.action === 'reply'
        ? { key: 'inspector.pill.reply', tone: 'good' }
        : b.action === 'quote'
          ? { key: 'inspector.pill.quote', tone: 'warn' }
          : { key: 'inspector.pill.post', tone: 'neutral', accent: true };
  }
}

function Field({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[74px_1fr] gap-2 px-3 py-1.5 border-b border-(--border)">
      <span className="text-(--text-dim)">{k}</span>
      <span className="min-w-0 wrap-break-word">{children}</span>
    </div>
  );
}
