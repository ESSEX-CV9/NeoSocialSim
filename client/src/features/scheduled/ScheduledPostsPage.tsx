import { formatWorldDateTimeCompact, type ScheduledPostView } from '@socialsim/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/endpoints';
import { useConfirm } from '../../components/ConfirmProvider';
import { EmptyBox, ErrorBox, Spinner } from '../../components/Feedback';
import { useI18n } from '../../i18n/I18nContext';
import { useCalendar } from '../../world/useCalendar';
import { useWorld } from '../../world/WorldContext';

/** 毫秒 → datetime-local 值（与 new Date(value) 互逆）。 */
function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ScheduledPostsPage() {
  const { t } = useI18n();
  const cal = useCalendar();
  const { simNow } = useWorld();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['scheduled'], queryFn: () => api.listScheduledPosts() });
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editValue, setEditValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const items = query.data?.items ?? [];
  const pending = items.filter((i) => i.status === 'pending');
  const others = items.filter((i) => i.status !== 'pending');
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['scheduled'] });

  const saveTime = async (item: ScheduledPostView) => {
    const at = new Date(editValue).getTime();
    if (!Number.isFinite(at) || at <= simNow()) {
      setError(t('composer.scheduleFuture'));
      return;
    }
    setError(null);
    try {
      await api.updateScheduledPost(item.id, { scheduledAt: at });
      setEditingId(null);
      invalidate();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const cancel = async (item: ScheduledPostView) => {
    if (!(await confirm({ title: t('scheduled.cancelConfirm'), danger: true }))) return;
    try {
      await api.cancelScheduledPost(item.id);
      invalidate();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const tags = (item: ScheduledPostView): string[] => {
    const out: string[] = [];
    if (item.replyToId !== null) out.push(t('scheduled.replyTag'));
    if (item.quoteOfId !== null) out.push(t('scheduled.quoteTag'));
    if (item.mediaIds.length) out.push(t('scheduled.mediaCount', { n: item.mediaIds.length }));
    return out;
  };

  const card = (item: ScheduledPostView) => (
    <div key={item.id} className="border-b border-x-border px-4 py-3">
      <div className="mb-1 flex items-center gap-2 text-[13px]">
        <span
          className={`rounded-full px-2 py-0.5 font-bold ${
            item.status === 'pending'
              ? 'bg-x-blue/15 text-x-blue'
              : item.status === 'published'
                ? 'bg-emerald-500/15 text-emerald-500'
                : 'bg-x-red/15 text-x-red'
          }`}
        >
          {t(`scheduled.${item.status}`)}
        </span>
        {tags(item).map((tag) => (
          <span key={tag} className="text-x-dim">
            {tag}
          </span>
        ))}
        <span className="ml-auto text-x-dim">
          {t('scheduled.sendAt', { time: formatWorldDateTimeCompact(item.scheduledAt, cal) })}
        </span>
      </div>
      <div className="whitespace-pre-wrap wrap-break-word text-[15px]">{item.content || '—'}</div>
      {item.status === 'failed' && <div className="mt-1 text-[13px] text-x-red">{t('scheduled.failedHint')}</div>}
      {item.status === 'published' && item.publishedPostId !== null && (
        <Link to={`/post/${item.publishedPostId}`} className="mt-1 inline-block text-[13px] text-x-blue hover:underline">
          {t('scheduled.viewPublished')}
        </Link>
      )}
      {item.status === 'pending' &&
        (editingId === item.id ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="datetime-local"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              className="rounded-lg border border-x-border bg-x-bg px-2 py-1 text-[14px] outline-none focus:border-x-blue"
            />
            <button
              onClick={() => void saveTime(item)}
              className="rounded-full bg-x-blue px-3 py-1 text-[13px] font-bold text-white hover:bg-x-blue-dark"
            >
              {t('scheduled.save')}
            </button>
            <button onClick={() => setEditingId(null)} className="text-[13px] text-x-dim hover:text-x-text">
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <div className="mt-2 flex items-center gap-4 text-[13px]">
            <button
              onClick={() => {
                setEditingId(item.id);
                setEditValue(toLocalInput(item.scheduledAt));
                setError(null);
              }}
              className="text-x-blue hover:underline"
            >
              {t('scheduled.edit')}
            </button>
            <button onClick={() => void cancel(item)} className="text-x-red hover:underline">
              {t('common.cancel')}
            </button>
          </div>
        ))}
    </div>
  );

  return (
    <div>
      <div className="glass-header px-4 py-3 text-[17px] font-bold">{t('scheduled.title')}</div>
      {query.isLoading && <Spinner />}
      {query.isError && <ErrorBox error={query.error} />}
      {error && <div className="px-4 py-2 text-[13px] text-x-red">{error}</div>}
      {pending.map(card)}
      {others.map(card)}
      {query.isSuccess && items.length === 0 && <EmptyBox icon="ri-timer-line" text={t('scheduled.empty')} />}
    </div>
  );
}
