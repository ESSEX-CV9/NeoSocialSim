import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';

/**
 * 无限下滚哨兵（对齐 X/Twitter：滚到接近底部自动加载下一页，不出现「加载更多」按钮）。
 * 用 IntersectionObserver 观察一个底部哨兵；进入视口（提前 800px 预载）且不在取数中 → 取下一页。
 * 依赖 isFetching 重建 observer：一页取完后若哨兵仍在视口，会立即再触发、把可见区连续填满。
 * 各列表页共用一份——主页时间线、个人页、搜索、通知、书签、回复串等一并变无限下滚。
 */
export function LoadMore({
  hasNextPage,
  isFetching,
  onClick,
}: {
  hasNextPage: boolean;
  isFetching: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  const sentinel = useRef<HTMLDivElement>(null);
  const cb = useRef(onClick);
  cb.current = onClick;

  useEffect(() => {
    const el = sentinel.current;
    // 取数中不观察：本次取完 isFetching 翻回 false → 本 effect 重跑重建 observer，
    // 若哨兵仍在视口，IntersectionObserver 会对当前相交状态立即回调 → 继续取下一页（连锁填满）。
    if (!el || !hasNextPage || isFetching) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) cb.current();
      },
      { rootMargin: '800px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNextPage, isFetching]);

  if (!hasNextPage) return null;
  return (
    <div ref={sentinel} className="p-4 text-center text-[15px] text-x-dim">
      {isFetching ? t('common.loading') : ''}
    </div>
  );
}
