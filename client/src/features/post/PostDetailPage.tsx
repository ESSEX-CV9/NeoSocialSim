import type { PostView } from '@socialsim/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/endpoints';
import { patchPostById } from '../../api/postCache';
import { useAuth } from '../../auth/AuthContext';
import { Avatar } from '../../components/Avatar';
import { Composer } from '../../components/Composer';
import { ErrorBox, Spinner } from '../../components/Feedback';
import { LoadMore } from '../../components/LoadMore';
import { PostCard } from '../../components/PostCard';
import { usePagedQuery } from '../../components/usePagedQuery';
import { useI18n } from '../../i18n/I18nContext';
import { ReplyThread } from './ReplyThread';

/** 楼中楼部分展开条数：整组最多 4 张卡 = 层主 1 + 楼中楼 3（服务端沿对话链选取，楼主回复优先） */
const CHILD_PREVIEW = 3;
/** 祖先链向上回溯的安全上限 */
const ANCESTOR_CAP = 20;

export function PostDetailPage() {
  const { id: idParam } = useParams();
  const id = Number(idParam);
  const { user } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [composerOpen, setComposerOpen] = useState(false);

  const post = useQuery({
    queryKey: ['post', id],
    queryFn: () => api.getPost(id),
    enabled: Number.isFinite(id),
  });
  const view = post.data?.post;

  // 祖先链：沿"回复了谁"一路取到根帖，整条摆在焦点帖上方（X 详情行为）
  const parentId = view?.replyToId ?? null;
  const ancestors = useQuery({
    queryKey: ['post-ancestors', id, parentId],
    enabled: parentId !== null,
    queryFn: async () => {
      const chain: PostView[] = [];
      let cur: number | null = parentId;
      for (let depth = 0; cur !== null && depth < ANCESTOR_CAP; depth++) {
        try {
          const r = await api.getPost(cur);
          chain.unshift(r.post);
          cur = r.post.replyToId;
        } catch {
          break; // 取不到（越权/异常）就从这截断，已取到的照常显示
        }
      }
      return chain;
    },
  });

  const replies = usePagedQuery(
    ['replies', id],
    (cursor) => api.getReplies(id, cursor, CHILD_PREVIEW),
    { enabled: Number.isFinite(id) },
  );

  // 折叠回复（"被折叠的更多回复"）：常规回复全部取尽后才开始拉，平铺按页放出。
  const repliesExhausted = replies.isSuccess && !replies.hasNextPage;
  const folded = usePagedQuery(
    ['replies-folded', id],
    (cursor) => api.getFoldedReplies(id, cursor),
    { enabled: Number.isFinite(id) && repliesExhausted },
  );

  if (post.isLoading) return <Spinner />;
  if (post.isError) return <ErrorBox error={post.error} />;
  if (!view) return null;

  return (
    <div>
      <div className="glass-header flex items-center gap-5 px-3 py-2">
        <button
          onClick={() => navigate(-1)}
          className="flex size-9 items-center justify-center rounded-full transition-colors duration-200 hover:bg-x-input"
        >
          <i className="ri-arrow-left-line text-[16px]" />
        </button>
        <span className="text-[17px] font-bold">{t('nav.home')}</span>
      </div>

      {parentId !== null && ancestors.isLoading && <Spinner />}
      {ancestors.data?.map((a) => (
        <PostCard key={a.id} post={a} threadTop />
      ))}

      <PostCard post={view} large onReply={() => setComposerOpen(true)} onDeleted={() => navigate('/')} />

      {/* 回复区：默认收起为窄条，点击展开为完整回复框（与 X 一致） */}
      {user &&
        !view.deleted &&
        (composerOpen ? (
          <div className="border-b border-x-border">
            <div className="px-4 pt-3 pl-17 text-[14px] text-x-dim">
              {t('post.replyingTo', { handle: view.author.handle })}
            </div>
            <Composer
              replyToId={id}
              placeholder={t('composer.replyPlaceholder')}
              buttonText={t('composer.reply')}
              autoFocus
              bordered={false}
              onPosted={() => {
                setComposerOpen(false);
                patchPostById(queryClient, id, (p) => ({ replyCount: p.replyCount + 1 }));
                void queryClient.invalidateQueries({ queryKey: ['replies', id] });
                void queryClient.invalidateQueries({ queryKey: ['post', id] });
              }}
            />
          </div>
        ) : (
          <button
            onClick={() => setComposerOpen(true)}
            className="flex w-full cursor-text items-center gap-3 border-b border-x-border px-4 py-2.5 transition-colors duration-200 hover:bg-x-hover"
          >
            <Avatar handle={user.handle} avatarUrl={user.avatarUrl} size={40} />
            <span className="flex-1 text-left text-[17px] text-x-dim">
              {t('composer.replyPlaceholder')}
            </span>
            <span className="rounded-full bg-x-blue px-4 py-1.5 text-[15px] font-bold text-white opacity-50">
              {t('composer.reply')}
            </span>
          </button>
        ))}

      {replies.items.map((reply) => (
        <ReplyThread key={reply.id} reply={reply} />
      ))}
      <LoadMore
        hasNextPage={!!replies.hasNextPage}
        isFetching={replies.isFetchingNextPage}
        onClick={() => void replies.fetchNextPage()}
      />

      {/* 被折叠的更多回复：常规回复取尽后放出（平铺，无楼中楼） */}
      {repliesExhausted && folded.items.length > 0 && (
        <>
          <div className="flex items-center gap-2 border-b border-x-border px-4 py-2.5 text-[14px] text-x-dim">
            <i className="ri-eye-off-line" />
            {t('post.foldedReplies')}
          </div>
          {folded.items.map((reply) => (
            <PostCard key={reply.id} post={reply} />
          ))}
          <LoadMore
            hasNextPage={!!folded.hasNextPage}
            isFetching={folded.isFetchingNextPage}
            onClick={() => void folded.fetchNextPage()}
          />
        </>
      )}
    </div>
  );
}
