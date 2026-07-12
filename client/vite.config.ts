import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 端口与 /api 代理目标默认与既有一致；studio 起前端时会注入这两个环境变量以对齐后端端口。
const WEB_PORT = Number(process.env.SOCIALSIM_WEB_PORT ?? 5173);
const API_TARGET = process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: WEB_PORT,
    proxy: {
      '/api': API_TARGET,
    },
  },
});
