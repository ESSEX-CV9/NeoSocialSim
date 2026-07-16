#!/usr/bin/env node
/**
 * 把设计令牌从 ui/src/theme.css 同步到教程站 tutorial/assets/theme.css。
 *
 * 教程站是纯静态页（GitHub Pages 直接发布仓库文件，无构建步骤），引不了 workspace 里的源码，
 * 只能持有一份拷贝。跑这个脚本让拷贝跟上游一致——编辑器换了主题色，教程站不会慢慢飘。
 *
 *   node scripts/sync-tutorial-theme.mjs          同步
 *   node scripts/sync-tutorial-theme.mjs --check  只查是否已过期（CI/提交前自检用，过期退码 1）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'ui', 'src', 'theme.css');
const dest = join(root, 'tutorial', 'assets', 'theme.css');
const checkOnly = process.argv.includes('--check');

const banner = `/* 由 scripts/sync-tutorial-theme.mjs 从 ui/src/theme.css 同步生成——不要直接改这个文件。
   改令牌请改 ui/src/theme.css，然后跑 npm run sync:tutorial */\n`;

const wanted = banner + readFileSync(src, 'utf8');
const current = existsSync(dest) ? readFileSync(dest, 'utf8') : null;

if (current === wanted) {
  console.log('tutorial/assets/theme.css 已是最新。');
  process.exit(0);
}

if (checkOnly) {
  console.error('tutorial/assets/theme.css 已过期——跑 npm run sync:tutorial 更新它。');
  process.exit(1);
}

writeFileSync(dest, wanted);
console.log('已同步 ui/src/theme.css → tutorial/assets/theme.css');
