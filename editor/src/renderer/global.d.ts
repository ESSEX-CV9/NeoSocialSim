export {};

// prismjs 语言子模块无类型声明，仅作副作用引入（注册 YAML 语法到 Prism）。
declare module 'prismjs/components/prism-yaml';

declare global {
  interface Window {
    editor: {
      /** 编辑器后端地址，renderer 一切数据从此处取。 */
      backendUrl: string;
      /** 在系统默认浏览器打开外部 URL（真人「进去玩」）。 */
      openExternal: (url: string) => Promise<void>;
      /** 自绘标题栏窗口控制（无边框窗口）。 */
      win: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximizeChange: (cb: (maximized: boolean) => void) => () => void;
      };
    };
  }
}
