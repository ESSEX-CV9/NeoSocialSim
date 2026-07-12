import { useCallback, useEffect, useState } from 'react';
import { Button, Card, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 数据统计面板（docs/editor-redesign.md §7，落"观察"工作区）：世界的账号/帖量/互动/话题/活跃度一览。
 * 全从 world.db 现算（社交站 admin 聚合端点 GET /api/admin/stats），只读、周期刷新。
 * 已按重构重建表现层：设计系统组件（Button/Card）+ 令牌 + 全 i18n；取数/刷新逻辑复用。
 */

interface Stats {
  now: number;
  users: { total: number; bots: number; real: number };
  posts: { total: number; topLevel: number; replies: number; quotes: number; folded: number; last24h: number };
  interactions: { likes: number; reposts: number; follows: number };
  topics: { total: number; active: number };
  span: { earliest: number | null; latest: number | null };
  activeAuthorsLast24h: number;
  topAuthors: Array<{ handle: string; displayName: string; posts: number }>;
  topTopics: Array<{ title: string; heat: number; stage: string }>;
}

const num = (n: number): string => n.toLocaleString('zh-CN');

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string | undefined }) {
  return (
    <Card className="px-3 py-2 min-w-0">
      <div className="text-[11px] text-(--text-dim) truncate">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{typeof value === 'number' ? num(value) : value}</div>
      {sub && <div className="text-[11px] text-(--text-faint) truncate">{sub}</div>}
    </Card>
  );
}

export function StatsPanel(_props: PanelProps) {
  const { t } = useI18n();
  const backend = window.editor.backendUrl;
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const r = await fetch(`${backend}/api/stats`);
      if (!r.ok) throw new Error(`backend ${r.status}`);
      setStats((await r.json()) as Stats);
      setErr(null);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }, [backend]);

  useEffect(() => {
    void reload();
    const id = setInterval(() => void reload(), 10_000);
    return () => clearInterval(id);
  }, [reload]);

  return (
    <div className="flex flex-col h-full text-(--text)">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-(--border) bg-(--glass-2) backdrop-blur-md text-xs">
        <i className="ri-bar-chart-box-line text-(--accent)" />
        <span className="font-semibold">{t('stats.title')}</span>
        {stats && <span className="text-(--text-dim)">{t('stats.simTime', { time: formatSimTime(stats.now) })}</span>}
        <Button size="sm" icon="ri-refresh-line" className="ml-auto" onClick={() => void reload()}>
          {t('stats.refresh')}
        </Button>
      </div>

      {err && <p className="px-3 py-2 text-(--crit) text-xs">{t('stats.backendDown', { err })}</p>}
      {!err && !stats && <p className="px-3 py-4 text-(--text-dim) text-sm">{t('stats.loading')}</p>}

      {stats && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-4 text-xs">
          <section>
            <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('stats.overview')}</h3>
            <div className="grid grid-cols-2 min-[520px]:grid-cols-4 gap-2">
              <StatCard label={t('stats.accounts')} value={stats.users.total} sub={t('stats.accounts.sub', { bots: num(stats.users.bots), real: num(stats.users.real) })} />
              <StatCard label={t('stats.posts')} value={stats.posts.total} sub={t('stats.posts.sub', { top: num(stats.posts.topLevel), replies: num(stats.posts.replies), quotes: num(stats.posts.quotes) })} />
              <StatCard label={t('stats.interactions')} value={num(stats.interactions.likes + stats.interactions.reposts + stats.interactions.follows)} sub={t('stats.interactions.sub', { likes: num(stats.interactions.likes), reposts: num(stats.interactions.reposts), follows: num(stats.interactions.follows) })} />
              <StatCard label={t('stats.topics')} value={stats.topics.total} sub={t('stats.topics.sub', { active: num(stats.topics.active) })} />
            </div>
          </section>

          <section>
            <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('stats.activity')}</h3>
            <div className="grid grid-cols-2 min-[520px]:grid-cols-4 gap-2">
              <StatCard label={t('stats.posts24h')} value={stats.posts.last24h} />
              <StatCard label={t('stats.authors24h')} value={stats.activeAuthorsLast24h} />
              <StatCard label={t('stats.folded')} value={stats.posts.folded} />
              <StatCard
                label={t('stats.span')}
                value={stats.span.earliest != null && stats.span.latest != null ? t('stats.spanHours', { n: Math.round((stats.span.latest - stats.span.earliest) / 3600000) }) : '—'}
                sub={stats.span.earliest != null ? t('stats.spanRange', { from: formatSimTime(stats.span.earliest), to: formatSimTime(stats.span.latest!) }) : undefined}
              />
            </div>
          </section>

          <section className="grid grid-cols-1 min-[720px]:grid-cols-2 gap-4">
            <div>
              <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('stats.topAuthors')}</h3>
              {stats.topAuthors.length === 0 ? (
                <p className="text-(--text-dim)">{t('stats.noPosts')}</p>
              ) : (
                <div className="border border-(--border) rounded-[10px] overflow-hidden">
                  {stats.topAuthors.map((a, i) => (
                    <div key={a.handle} className="flex items-center gap-2 px-2.5 py-1 bg-(--surface) border-b border-(--border) last:border-b-0">
                      <span className="w-5 text-(--text-faint) tabular-nums text-right">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">{a.displayName}</div>
                        <div className="text-(--text-dim) text-[11px] truncate">@{a.handle}</div>
                      </div>
                      <span className="tabular-nums font-semibold">{num(a.posts)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-(--text-dim) font-semibold mb-1.5">{t('stats.topTopics')}</h3>
              {stats.topTopics.length === 0 ? (
                <p className="text-(--text-dim)">{t('stats.noTopics')}</p>
              ) : (
                <div className="border border-(--border) rounded-[10px] overflow-hidden">
                  {stats.topTopics.map((tp) => (
                    <div key={tp.title} className="flex items-center gap-2 px-2.5 py-1 bg-(--surface) border-b border-(--border) last:border-b-0">
                      <div className="min-w-0 flex-1 truncate">{tp.title}</div>
                      <span className="text-(--text-dim) text-[11px]">{tp.stage}</span>
                      <span className="tabular-nums font-semibold text-(--warn)">{num(tp.heat)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
