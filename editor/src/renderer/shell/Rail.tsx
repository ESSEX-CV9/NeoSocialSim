import { useI18n } from '@socialsim/ui';
import { WORKSPACES } from '../workspaces/workspaces.js';
import { useShellState, setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/** 左竖 rail：工作区导航（轻引导主入口）。建构类在上、接入类在分隔线下（照 mockup 的 .rail .sep）。 */
export function Rail() {
  const { workspace } = useShellState();
  const { t } = useI18n();
  const build = WORKSPACES.filter((w) => w.section !== 'tools');
  const tools = WORKSPACES.filter((w) => w.section === 'tools');

  const item = (w: (typeof WORKSPACES)[number]) => {
    const on = w.id === workspace;
    return (
      <button
        key={w.id}
        onClick={() => setWorkspace(w.id)}
        title={t(w.name)}
        {...infoOn(t(w.info))}
        className={`relative w-9 h-9 rounded-[11px] flex items-center justify-center text-[19px] cursor-pointer transition-all duration-200 ${
          on ? 'text-(--accent-ink)' : 'text-(--text-dim) hover:bg-(--surface) hover:text-(--text) hover:-translate-y-px'
        }`}
        style={on ? { background: 'var(--grad-accent)', boxShadow: '0 4px 14px color-mix(in oklab, var(--accent) 45%, transparent)' } : undefined}
      >
        <i className={w.icon} />
      </button>
    );
  };

  return (
    <div className="w-[54px] shrink-0 bg-(--glass-2) border-r border-(--border) backdrop-blur-xl flex flex-col items-center gap-1 py-2">
      {build.map(item)}
      <div className="flex-1" />
      {tools.map(item)}
    </div>
  );
}
