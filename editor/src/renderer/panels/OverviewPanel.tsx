import { useEffect, useState } from 'react';
import { Button, useI18n } from '@socialsim/ui';
import type { PanelProps } from './types.js';
import { setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';
import { openTutorial, TUTORIAL_FOR_CHECK } from '../state/tutorial.js';

/**
 * 世界总览进度清单（docs/editor-redesign.md §4，VS Code Walkthrough 范式）：
 * 建构待办由引擎检测世界真实数据状态自动打钩，每项一个「去做」跳到对应工作区。
 * 已按重构重建表现层：设计系统组件 + 令牌 + 全 i18n（label/hint 由 key 派生文案键）。
 */

interface Check {
  key: string;
  done: boolean;
  optional?: boolean;
  go?: string; // 跳到哪个工作区
}

async function detect(backend: string): Promise<{ worldName: string | null; checks: Check[] }> {
  const get = async (p: string): Promise<unknown> => {
    try {
      const r = await fetch(`${backend}${p}`);
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const [w, lore, npc, pools, variables, trace] = await Promise.all([
    get('/api/worlds/active'),
    get('/api/lore'),
    get('/api/npc-profiles'),
    get('/api/content-pools'),
    get('/api/variables'),
    get('/api/trace?limit=1'),
  ]);

  const meta = (w as { meta?: { id?: string; name?: string } } | null)?.meta ?? null;
  const loreN = ((lore as { files?: unknown[] } | null)?.files ?? []).length;
  const npcN = ((npc as { profiles?: unknown[] } | null)?.profiles ?? []).length;
  const p = pools as { components?: unknown[]; grammars?: unknown[]; pools?: unknown[] } | null;
  const poolN = (p?.components?.length ?? 0) + (p?.grammars?.length ?? 0) + (p?.pools?.length ?? 0);
  // "有没有自建变量面板"：世界层里不与出厂卡同键的卡（同键 = 对出厂卡的世界级重写，不算自建）。
  const vv = variables as { global?: Record<string, unknown>; world?: Record<string, unknown> } | null;
  const paramN = Object.keys(vv?.world ?? {}).filter((k) => !(k in (vv?.global ?? {}))).length;
  const traceN = ((trace as { events?: unknown[] } | null)?.events ?? []).length;

  const checks: Check[] = [
    // 入口 = 总览工作区的「世界管理」面板底部「新建世界」（顶栏世界菜单早已退役）。
    { key: 'world', done: !!meta?.id, go: 'overview' },
    { key: 'lore', done: loreN > 0, go: 'world' },
    { key: 'npc', done: npcN > 0, go: 'npc' },
    { key: 'pools', done: poolN > 0, go: 'world' },
    { key: 'params', done: paramN > 0, optional: true, go: 'world' },
    { key: 'sim', done: traceN > 0, go: 'observe' },
  ];
  return { worldName: meta?.name ?? meta?.id ?? null, checks };
}

export function OverviewPanel(_props: PanelProps) {
  const { t, locale } = useI18n();
  const backend = window.editor.backendUrl;
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [worldName, setWorldName] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    async function run(): Promise<void> {
      const r = await detect(backend);
      if (alive) {
        setChecks(r.checks);
        setWorldName(r.worldName);
      }
    }
    void run();
    const iv = setInterval(() => void run(), 5000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, [backend]);

  if (!checks) return <div className="p-4 text-(--text-dim) text-sm">{t('overview.loading')}</div>;

  const required = checks.filter((c) => !c.optional);
  const doneN = required.filter((c) => c.done).length;
  const undone = checks.filter((c) => !c.done);
  const done = checks.filter((c) => c.done);

  return (
    <div className="p-4 max-w-2xl">
      <div className="flex items-baseline gap-2 mb-1">
        <h2 className="text-base font-bold">{t('overview.title')}</h2>
        {worldName && <span className="text-(--text-dim) text-xs">· {worldName}</span>}
        <span className="flex-1" />
        {/* 从头读一遍的入口；逐项的「看教程」在每一行上。 */}
        <button
          className="text-(--accent) text-xs hover:underline cursor-pointer shrink-0"
          onClick={() => openTutorial(locale)}
          {...infoOn(t('overview.manual.info'))}
        >
          {t('overview.manual')} ↗
        </button>
      </div>
      <p className="text-(--text-dim) text-xs mb-4">
        {t('overview.progress', { done: doneN, total: required.length })}
      </p>

      <div className="space-y-2">
        {undone.map((c) => (
          <CheckRow key={c.key} c={c} />
        ))}
        {!undone.length && <div className="text-(--good) text-sm">{t('overview.allReady')}</div>}
      </div>

      {done.length > 0 && (
        <div className="mt-5">
          <div className="text-(--text-dim) text-[11px] mb-1.5">{t('overview.doneSection')}</div>
          <div className="space-y-1">
            {done.map((c) => (
              <CheckRow key={c.key} c={c} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CheckRow({ c }: { c: Check }) {
  const { t, locale } = useI18n();
  const hint = t(`overview.check.${c.key}.hint`);
  const tutorialPage = TUTORIAL_FOR_CHECK[c.key];
  return (
    <div
      className={`flex items-start gap-2.5 rounded-[12px] border px-3 py-2 transition-colors ${c.done ? 'border-(--border) opacity-70' : 'border-(--accent)'}`}
      style={c.done ? undefined : { background: 'color-mix(in oklab, var(--accent) 12%, transparent)' }}
      {...infoOn(hint)}
    >
      <i className={`mt-0.5 ${c.done ? 'ri-checkbox-circle-fill text-(--good)' : 'ri-checkbox-blank-circle-line text-(--text-faint)'}`} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{t(`overview.check.${c.key}.label`)}</span>
          {c.optional && (
            <span className="text-[10px] px-1 rounded border border-(--border) text-(--text-faint)">{t('overview.optional')}</span>
          )}
        </div>
        <div className="text-(--text-dim) text-xs mt-0.5">{hint}</div>
      </div>
      {/* 手册里讲这一步的那一章——卡住了就在这一行上直接看，不用自己去翻整本。 */}
      {tutorialPage && (
        <button
          className="shrink-0 text-(--text-dim) hover:text-(--accent) text-xs cursor-pointer whitespace-nowrap"
          onClick={() => openTutorial(locale, tutorialPage)}
          {...infoOn(t('overview.tutorial.info'))}
        >
          {t('overview.tutorial')}
        </button>
      )}
      {!c.done && c.go && (
        <Button variant="primary" size="sm" className="shrink-0" onClick={() => setWorkspace(c.go!)} {...infoOn(t('overview.go.info'))}>
          {t('overview.go')}
        </Button>
      )}
    </div>
  );
}
