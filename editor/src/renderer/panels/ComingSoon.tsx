/**
 * 待建面板占位：不是空白，而是"引导态"——说明这块要干什么、归属哪一期。
 * 与旧 PlaceholderPanel 不同：由工作区定义传入具体说明，不摆没内容的空面板入口。
 */
export function ComingSoon({ label, hint }: { label: string; hint?: string | undefined }) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-2 p-6 text-center text-(--dim)">
      <i className="ri-hammer-line text-2xl opacity-60" />
      <div className="text-sm font-semibold text-(--text)">{label}</div>
      {hint && <div className="text-xs max-w-xs leading-relaxed">{hint}</div>}
      <div className="text-[11px] opacity-60">待建</div>
    </div>
  );
}
