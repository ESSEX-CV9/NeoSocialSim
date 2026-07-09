import { WORKSPACES } from '../workspaces/workspaces.js';
import { useShellState, setWorkspace } from '../state/layout-store.js';
import { infoOn } from '../state/info-store.js';

/** 左竖 rail：工作区导航（轻引导主入口）。建构类在上、接入类在分隔线下（照 mockup 的 .rail .sep）。 */
export function Rail() {
  const { workspace } = useShellState();
  const build = WORKSPACES.filter((w) => w.section !== 'tools');
  const tools = WORKSPACES.filter((w) => w.section === 'tools');

  const item = (w: (typeof WORKSPACES)[number]) => {
    const on = w.id === workspace;
    return (
      <button
        key={w.id}
        onClick={() => setWorkspace(w.id)}
        title={w.name}
        {...infoOn(w.info)}
        className={`relative w-9 h-9 rounded-[10px] flex items-center justify-center text-[19px] cursor-pointer ${
          on ? 'bg-[#15202b] text-(--blue)' : 'text-(--dim) hover:bg-[#1a1d22] hover:text-(--text)'
        }`}
      >
        {on && <span className="absolute -left-2 w-[3px] h-6 rounded-r bg-(--blue)" />}
        <i className={w.icon} />
      </button>
    );
  };

  return (
    <div className="w-[54px] shrink-0 bg-(--panel2) border-r border-(--border) flex flex-col items-center gap-1 py-2">
      {build.map(item)}
      <div className="flex-1" />
      {tools.map(item)}
    </div>
  );
}
