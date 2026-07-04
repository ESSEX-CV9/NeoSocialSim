import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';
import { logger } from './logger.js';

/**
 * 应用实例级出网代理（data/media-search.json 的 proxy 字段，同 server 的 search-config 先例）：
 * Node fetch 不走系统代理，大模型（Gemini 等）与取图的外网请求在部分网络环境必须经代理。
 * 与 server 的全局 ProxyAgent 不同，这里用 EnvHttpProxyAgent 带 noProxy——模拟器高频打
 * 127.0.0.1:3000（社交站 API），本机地址必须直连，只有外网走代理。
 * 取消代理需重启进程（undici 无恢复默认 dispatcher 的公开 API）。
 */
export function applyInstanceProxy(dataDir: string): void {
  const file = join(dataDir, 'media-search.json');
  if (!existsSync(file)) return;
  try {
    const cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) as { proxy?: string };
    const proxy = cfg.proxy?.trim();
    if (!proxy) return;
    setGlobalDispatcher(
      new EnvHttpProxyAgent({ httpProxy: proxy, httpsProxy: proxy, noProxy: 'localhost,127.0.0.1' }),
    );
    logger.info(`出网代理已应用：外网经 ${proxy}，本机地址直连`);
  } catch (err) {
    logger.warn(`出网代理配置读取失败（不代理继续）：${String(err)}`);
  }
}
