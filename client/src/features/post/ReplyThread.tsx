import type { PostView } from '@socialsim/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/endpoints';
import { Spinner } from '../../components/Feedback';
import { PostCard } from '../../components/PostCard';
import { useI18n } from '../../i18n/I18nContext';

/**
 * 详情页回复串组（X 式楼中楼部分展开）：层主卡 + 服务端选出的 1-2 条子回复
 * （焦点帖楼主的回复优先，见 /replies?children=N），头像间连接线贯穿；
 * 「显示回复」就地展开该层全部直接子回复（更深的层级点卡片进详情看）。
 */
export function ReplyThread({ reply }: { reply: PostView }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const full = useQuery({
    queryKey: ['replies-expanded', reply.id],
    queryFn: () => api.getReplies(reply.id),
    enabled: expanded,
  });

  const children = expanded && full.data ? full.data.items : (reply.children ?? []);
  const hiddenCount = Math.max(0, reply.replyCount - children.length);
  const showMore = !expanded && hiddenCount > 0;
  const hasBelow = children.length > 0 || showMore || (expanded && full.isLoading);

  return (
    <div className="border-b border-x-border">
      <PostCard post={reply} threadTop={hasBelow} noBorder />
      {children.map((c, i) => (
        <PostCard key={c.id} post={c} threadTop={i < children.length - 1 || showMore} noBorder />
      ))}
      {expanded && full.isLoading && <Spinner />}
      {showMore && (
        <button
          onClick={() => setExpanded(true)}
          className="w-full px-4 pt-1 pb-3 pl-17 text-left text-[15px] text-x-blue transition-colors duration-200 hover:underline"
        >
          {t('post.showReplies')}
        </button>
      )}
    </div>
  );
}
