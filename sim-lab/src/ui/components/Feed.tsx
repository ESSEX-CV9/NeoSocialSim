import type { LabPost } from '../../engine/types';
import type { DisplayCounts } from '../../engine/systems/counts-system';

/** 时间线：顶层帖 + 其下回复（按时间），展示作者/语气/场景/赞数，帮你核对内容与状态相称。 */

const INTENT_ZH: Record<string, string> = { attack: '挑衅', mock: '阴阳', support: '夸夸', earnest: '正常' };

/** 大数缩写：1234→1.2k、12345→1.2w（中文习惯万）。 */
function fmtCount(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function Feed({
  posts,
  nameOf,
  countsOf,
}: {
  posts: LabPost[];
  nameOf: (id: number) => string;
  countsOf: (post: LabPost) => DisplayCounts;
}) {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const tops = posts.filter((p) => p.shape === 'standalone').slice().reverse();
  const byRoot = new Map<string, LabPost[]>();
  for (const p of posts) {
    if (p.shape !== 'reply') continue;
    const arr = byRoot.get(p.rootId);
    if (arr) arr.push(p);
    else byRoot.set(p.rootId, [p]);
  }

  const targetName = (p: LabPost): string | null => {
    if (!p.replyToId) return null;
    const parent = byId.get(p.replyToId);
    return parent ? nameOf(parent.authorId) : null;
  };

  if (!tops.length) {
    return <div className="empty">还没有帖子。点「▶ 播放」让世界跑起来。</div>;
  }

  return (
    <div className="feed-scroll">
      {tops.map((top) => (
        <div key={top.id}>
          <PostView post={top} author={nameOf(top.authorId)} replyTo={null} counts={countsOf(top)} />
          {(byRoot.get(top.id) ?? [])
            .slice()
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((r) => (
              <PostView
                key={r.id}
                post={r}
                author={nameOf(r.authorId)}
                replyTo={targetName(r)}
                counts={countsOf(r)}
              />
            ))}
        </div>
      ))}
    </div>
  );
}

function PostView({
  post,
  author,
  replyTo,
  counts,
}: {
  post: LabPost;
  author: string;
  replyTo: string | null;
  counts: DisplayCounts;
}) {
  const intent = post.trace?.intent;
  const realLikes = post.likedBy.size;
  // 注水赞 = 显示赞 − 真实赞（顶层帖才有；标题悬停拆开真实/沉默）。
  const phantomLikes = Math.max(0, counts.likes - realLikes);
  return (
    <div className={`post ${post.shape === 'reply' ? 'reply' : ''}`}>
      <div className="post-head">
        <span className="post-author">{author}</span>
        {replyTo && <span className="npc-handle">回复 {replyTo}</span>}
      </div>
      <div className="post-text">{post.text}</div>
      <div className="post-meta">
        {intent && <span className={`tag ${intent}`}>{INTENT_ZH[intent]}</span>}
        {post.scene && <span className="tag scene">{post.scene}</span>}
        {post.mode && !intent && <span className="tag">{post.mode}</span>}
        {counts.views > 0 && <span title="浏览量（注水）">👁 {fmtCount(counts.views)}</span>}
        {counts.likes > 0 && (
          <span title={`真实赞 ${realLikes} + 沉默的赞 ${phantomLikes}`}>👍 {fmtCount(counts.likes)}</span>
        )}
        {counts.reposts > 0 && <span title="转发（注水）">🔁 {fmtCount(counts.reposts)}</span>}
        {post.replyIds.length > 0 && <span>💬 {post.replyIds.length}</span>}
        {post.trace && (
          <span title="池 · 语法">
            {post.trace.poolId} · {post.trace.grammar}
          </span>
        )}
      </div>
    </div>
  );
}
