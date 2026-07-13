import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const dataDir = process.env.SOCIALSIM_DATA_DIR ?? path.join(repoRoot, 'data');

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: '127.0.0.1',
  dataDir,
  /** 是否由本后端静态托管前端网站（打包正路）。默认关——独立跑 server 时行为不变；
   *  合并后的编辑器 App 按「后端托管前端」开关注入 SOCIALSIM_SERVE_CLIENT=1 开启。 */
  serveClient: process.env.SOCIALSIM_SERVE_CLIENT === '1',
  /** 前端构建产物目录（托管开启时读）。默认 <repo>/client/dist，打包时经 env 覆盖。 */
  clientDir: process.env.SOCIALSIM_CLIENT_DIR ?? path.join(repoRoot, 'client', 'dist'),
  worldsDir: path.join(dataDir, 'worlds'),
  /** 视频工具二进制目录（yt-dlp.exe / ffmpeg/，实例级，设置页一键安装） */
  binDir: path.join(dataDir, 'bin'),
  /** 记录活动世界 id 等跨世界的服务器状态 */
  stateFile: path.join(dataDir, 'state.json'),
  /** JWT 签名密钥文件（首次启动自动生成） */
  jwtSecretFile: path.join(dataDir, 'jwt.secret'),
} as const;
