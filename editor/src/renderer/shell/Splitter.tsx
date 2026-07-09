import { useRef } from 'react';

/**
 * 可拖分隔条（手写，照 BridgePanel.dragEdge 范式；回退方案 react-resizable-panels 见 docs/editor-redesign.md 2.2）。
 * 竖杆一根，拖动改目标固定栏的宽度（夹住上下限，谁都压不扁）。
 * dir='left'：拖动增大左侧目标栏（往右拖变宽）；dir='right'：拖动增大右侧目标栏（往左拖变宽）。
 */
export function Splitter({
  width,
  min = 160,
  max = 900,
  dir,
  onResize,
}: {
  width: number;
  min?: number;
  max?: number;
  dir: 'left' | 'right';
  onResize: (next: number) => void;
}) {
  const startX = useRef(0);
  const startW = useRef(0);

  function onDown(e: React.MouseEvent): void {
    e.preventDefault();
    startX.current = e.clientX;
    startW.current = width;
    const move = (ev: MouseEvent): void => {
      const dx = ev.clientX - startX.current;
      const delta = dir === 'left' ? dx : -dx;
      const next = Math.max(min, Math.min(max, startW.current + delta));
      onResize(next);
    };
    const up = (): void => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.body.style.cursor = 'ew-resize';
  }

  return (
    <div
      onMouseDown={onDown}
      className="group relative w-1.5 shrink-0 cursor-ew-resize flex justify-center bg-(--bg)"
      title="拖动调整栏宽"
    >
      <span className="w-px h-full bg-(--border) group-hover:bg-(--blue) transition-colors" />
    </div>
  );
}
