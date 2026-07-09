import { useCallback, useEffect, useState } from 'react';
import type { PanelProps } from './types.js';
import { formatSimTime } from './trace-meta.js';

/**
 * 数据统计面板（docs/editor-redesign.md §7，落"观察"工作区）：世界的账号/帖量/互动/话题/活跃度一览。
 * 全从 world.db 现算（社交站 admin 聚合端点 GET /api/admin/stats），只读、周期刷新。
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

function Card({ label, value, sub }: { label: string; value: string | number; sub?: string | undefined }) {
  return (
    <div className="border border-(--border) rounded-md bg-(--panel2) px-3 py-2 min-w-0">
      <div className="text-[11px] text-(--dim) truncate">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{typeof value === 'number' ? num(value) : value}</div>
      {sub && <div className="text-[11px] text-(--dim) truncate">{sub}</div>}
    </div>
  );
}

export function StatsPanel(_props: PanelProps) {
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
      <div className="flex items-center gap-2 px-3 py-2 border-b border-(--border) text-xs">
        <i className="ri-bar-chart-box-line text-(--blue)" />
        <span className="font-semibold">数据统计</span>
        {stats && <span className="text-(--dim)">世界时间 {formatSimTime(stats.now)}</span>}
        <button onClick={() => void reload()} className="ml-auto px-1.5 py-0.5 rounded border border-(--border) bg-(--panel2) cursor-pointer hover:bg-[#2a2e33]">
          <i className="ri-refresh-line" /> 刷新
        </button>
      </div>

      {err && <p className="px-3 py-2 text-(--pink) text-xs">编辑器后端 / 社交站不可达：{err}</p>}
      {!err && !stats && <p className="px-3 py-4 text-(--dim) text-sm">加载统计…</p>}

      {stats && (
        <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-4 text-xs">
          <section>
            <h3 className="text-(--dim) font-semibold mb-1.5">概览</h3>
            <div className="grid grid-cols-2 min-[520px]:grid-cols-4 gap-2">
              <Card label="账号" value={stats.users.total} sub={`虚拟 ${num(stats.users.bots)} · 真人 ${num(stats.users.real)}`} />
              <Card label="帖子（总）" value={stats.posts.total} sub={`顶层 ${num(stats.posts.topLevel)} · 回复 ${num(stats.posts.replies)} · 引用 ${num(stats.posts.quotes)}`} />
              <Card label="互动" value={num(stats.interactions.likes + stats.interactions.reposts + stats.interactions.follows)} sub={`赞 ${num(stats.interactions.likes)} · 转 ${num(stats.interactions.reposts)} · 关注 ${num(stats.interactions.follows)}`} />
              <Card label="话题" value={stats.topics.total} sub={`活跃 ${num(stats.topics.active)}`} />
            </div>
          </section>

          <section>
            <h3 className="text-(--dim) font-semibold mb-1.5">活跃度</h3>
            <div className="grid grid-cols-2 min-[520px]:grid-cols-4 gap-2">
              <Card label="近 24 小时发帖" value={stats.posts.last24h} />
              <Card label="近 24 小时活跃作者" value={stats.activeAuthorsLast24h} />
              <Card label="折叠回复（注水实体化）" value={stats.posts.folded} />
              <Card
                label="内容时间跨度"
                value={stats.span.earliest != null && stats.span.latest != null ? `${Math.round((stats.span.latest - stats.span.earliest) / 3600000)} 小时` : '—'}
                sub={stats.span.earliest != null ? `${formatSimTime(stats.span.earliest)} → ${formatSimTime(stats.span.latest!)}` : undefined}
              />
            </div>
          </section>

          <section className="grid grid-cols-1 min-[720px]:grid-cols-2 gap-4">
            <div>
              <h3 className="text-(--dim) font-semibold mb-1.5">最高产账号</h3>
              {stats.topAuthors.length === 0 ? (
                <p className="text-(--dim)">暂无帖子。</p>
              ) : (
                <div className="border border-(--border) rounded-md overflow-hidden">
                  {stats.topAuthors.map((a, i) => (
                    <div key={a.handle} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                      <span className="w-5 text-(--dim) tabular-nums text-right">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">{a.displayName}</div>
                        <div className="text-(--dim) text-[11px] truncate">@{a.handle}</div>
                      </div>
                      <span className="tabular-nums font-semibold">{num(a.posts)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-(--dim) font-semibold mb-1.5">最热话题</h3>
              {stats.topTopics.length === 0 ? (
                <p className="text-(--dim)">暂无话题。</p>
              ) : (
                <div className="border border-(--border) rounded-md overflow-hidden">
                  {stats.topTopics.map((t) => (
                    <div key={t.title} className="flex items-center gap-2 px-2.5 py-1 border-b border-[#15171b] last:border-b-0">
                      <div className="min-w-0 flex-1 truncate">{t.title}</div>
                      <span className="text-(--dim) text-[11px]">{t.stage}</span>
                      <span className="tabular-nums font-semibold text-(--amber)">{num(t.heat)}</span>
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
