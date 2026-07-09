import { useEffect, useState } from 'react';
import type { PanelProps } from './types.js';
import { setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/**
 * 世界总览进度清单（docs/editor-redesign.md §4，VS Code Walkthrough 范式）：
 * 建构待办由引擎检测世界真实数据状态自动打钩，每项一个「去做」跳到对应工作区。
 * 新手不看文档，顺着没做的往下走即可。
 */

interface Check {
  key: string;
  label: string;
  hint: string;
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
  const [w, lore, npc, pools, params, trace] = await Promise.all([
    get('/api/worlds/active'),
    get('/api/lore'),
    get('/api/npc-profiles'),
    get('/api/content-pools'),
    get('/api/params'),
    get('/api/trace?limit=1'),
  ]);

  const meta = (w as { meta?: { id?: string; name?: string } } | null)?.meta ?? null;
  const loreN = ((lore as { files?: unknown[] } | null)?.files ?? []).length;
  const npcN = ((npc as { profiles?: unknown[] } | null)?.profiles ?? []).length;
  const p = pools as { components?: unknown[]; grammars?: unknown[]; pools?: unknown[] } | null;
  const poolN = (p?.components?.length ?? 0) + (p?.grammars?.length ?? 0) + (p?.pools?.length ?? 0);
  const paramN = Object.keys((params as { world?: Record<string, unknown> } | null)?.world ?? {}).length;
  const traceN = ((trace as { events?: unknown[] } | null)?.events ?? []).length;

  const checks: Check[] = [
    { key: 'world', label: '创建世界', hint: '编辑器跟随当前活动世界。没有就点顶栏的世界菜单「新建世界」建一个并激活。', done: !!meta?.id },
    { key: 'lore', label: '写世界设定', hint: '世界观、规则、重要事件——大模型生成内容时按需查阅。', done: loreN > 0, go: 'world' },
    { key: 'npc', label: '建至少一个角色', hint: '身份、数值、人设，以及各状态下怎么说话。', done: npcN > 0, go: 'npc' },
    { key: 'pools', label: '备内容池底噪', hint: '最廉价的兜底内容——没有大模型内容时用模板拼句。', done: poolN > 0, go: 'world' },
    { key: 'params', label: '定义世界参数', hint: '角色内心由哪些数字构成。不定义则沿用内置参数，可跳过。', done: paramN > 0, optional: true, go: 'world' },
    { key: 'sim', label: '跑起模拟观察', hint: '启动模拟器，看时间线上真的有人发帖、互动。', done: traceN > 0, go: 'observe' },
  ];
  return { worldName: meta?.name ?? meta?.id ?? null, checks };
}

export function OverviewPanel(_props: PanelProps) {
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
    const t = setInterval(() => void run(), 5000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [backend]);

  if (!checks) return <div className="p-4 text-(--dim) text-sm">加载世界状态…</div>;

  const required = checks.filter((c) => !c.optional);
  const doneN = required.filter((c) => c.done).length;
  const undone = checks.filter((c) => !c.done);
  const done = checks.filter((c) => c.done);

  return (
    <div className="p-4 max-w-2xl">
      <div className="flex items-baseline gap-2 mb-1">
        <h2 className="text-base font-bold">世界总览</h2>
        {worldName && <span className="text-(--dim) text-xs">· {worldName}</span>}
      </div>
      <p className="text-(--dim) text-xs mb-4">
        建构进度 {doneN}/{required.length}——顺着下面没做的往下走即可，不用先读文档。
      </p>

      <div className="space-y-2">
        {undone.map((c) => (
          <CheckRow key={c.key} c={c} />
        ))}
        {!undone.length && <div className="text-(--green,#3ba55c) text-sm">全部就绪，世界可以跑起来了。</div>}
      </div>

      {done.length > 0 && (
        <div className="mt-5">
          <div className="text-(--dim) text-[11px] mb-1.5">已完成</div>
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
  return (
    <div
      className={`flex items-start gap-2.5 rounded-lg border px-3 py-2 ${c.done ? 'border-(--border) opacity-70' : 'border-(--blue) bg-[#15202b]'}`}
      {...infoOn(c.hint)}
    >
      <i className={`mt-0.5 ${c.done ? 'ri-checkbox-circle-fill text-(--green,#3ba55c)' : 'ri-checkbox-blank-circle-line text-(--dim)'}`} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{c.label}</span>
          {c.optional && <span className="text-[10px] px-1 rounded border border-(--border) text-(--dim)">可选</span>}
        </div>
        <div className="text-(--dim) text-xs mt-0.5">{c.hint}</div>
      </div>
      {!c.done && c.go && (
        <button
          onClick={() => setWorkspace(c.go!)}
          className="shrink-0 text-xs px-2 py-1 rounded-lg bg-(--blue) text-white cursor-pointer hover:brightness-110"
        >
          去做
        </button>
      )}
    </div>
  );
}
