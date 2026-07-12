import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = __dirname;

export default defineConfig({
  main: {
    // @socialsim/shared 是纯 TS 源码工作区包（无构建产物）：必须随包内联编译，不能外部化——
    // 外部化后系统 node 会直接加载 shared/src/index.ts 并按 .js 后缀找文件而崩（值导入时才触发）。
    plugins: [externalizeDepsPlugin({ exclude: ['@socialsim/shared'] })],
    build: {
      rollupOptions: {
        // main 进程 + 编辑器后端（main 以 utilityProcess fork server.js 子进程）
        input: {
          index: resolve(root, 'src/main/index.ts'),
          server: resolve(root, 'src/server/index.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@socialsim/shared'] })],
    build: {
      rollupOptions: {
        input: { index: resolve(root, 'src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    // 渲染 dev server 基准端口设在 5173 之上：vite 端口回退往上走，故永不回落抢占网站(5173)。
    // 不用 strictPort——端口被占则自动顺延，而非硬失败退出。Electron 窗口按实际端口加载。
    server: { port: 5178 },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: { index: resolve(root, 'src/renderer/index.html') },
      },
    },
  },
});
