import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = __dirname;
const repoRoot = resolve(root, '..');

// sim-lab 直接引用真实组装引擎（simulator/src/content-pool/assembler.ts，纯函数、只依赖 shared 类型），
// 它在 sim-lab 目录之外，故放开 Vite 文件系统访问到仓库根。单一真相源：lab 测的就是真引擎。
export default defineConfig({
  root,
  plugins: [react()],
  server: {
    fs: { allow: [repoRoot] },
  },
});
