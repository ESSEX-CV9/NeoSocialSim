/** Studio 界面文案表。中英双语，组件只引 key（禁止硬编码文案，见 memory i18n-mandatory-never-hardcode-locale）。 */

export const messages = {
  'zh-CN': {
    'app.title': 'SocialSim Studio',
    'app.subtitle': '总控台',

    'lang.zh': '中文',
    'lang.en': 'English',

    // 顶栏
    'topbar.world': '世界',
    'topbar.noWorld': '无活动世界',
    'topbar.startAll': '全部启动',
    'topbar.stopAll': '全部停止',

    // rail 分区
    'nav.overview': '总览',
    'nav.worlds': '世界',
    'nav.settings': '设置',

    // 服务
    'svc.server': '后端服务器',
    'svc.server.desc': 'Fastify API · 社交站主库',
    'svc.server.dep': '基础服务 · 其它三个都依赖它',
    'svc.client': '前端网站',
    'svc.client.desc': 'Vite 开发服务器',
    'svc.client.dep': '需要后端 · 玩家浏览器访问',
    'svc.simulator': '模拟器',
    'svc.simulator.desc': 'ECS 模拟引擎 · 控制口',
    'svc.simulator.dep': '需要后端 · 只允许一个实例',
    'svc.editor': '世界编辑器',
    'svc.editor.desc': 'Electron 编辑器 · 独立窗口',
    'svc.editor.dep': '需要后端 · 单独窗口打开',

    'status.stopped': '未启动',
    'status.starting': '启动中',
    'status.running': '运行中',
    'status.crashed': '异常退出',
    'status.external': '外部运行中',

    'action.start': '启动',
    'action.stop': '停止',
    'action.restart': '重启',
    'action.close': '关闭',
    'action.open': '打开',

    // 总览
    'overview.title': '总览',
    'overview.lead': '一眼看清整套系统的运行状态，一键起停，逐项管理。',
    'health.allRunning': '全部运行中',
    'health.allStopped': '全部已停止',
    'health.partial': '运行中 · 核心服务已就绪',
    'health.uptime': '运行时长',
    'health.activeWorld': '活动世界',
    'health.site': '网站',
    'section.base': '基础服务',
    'section.dependsBackend': '依赖后端',
    'port.label': '端口',
    'port.backend': '后端',
    'port.lockedHint': '运行中不能改端口，先停止该服务',

    // 日志坞
    'log.title': '日志',
    'log.all': '全部',
    'log.empty': '暂无日志',
    'log.autoscroll': '自动滚动',
    'log.clear': '清空',
    'log.levelAll': '全部级别',
    'log.levelWarn': '仅 WARN+',
    'log.levelError': '仅 ERROR',

    // 世界（后续阶段落实）
    'worlds.title': '世界',
    'worlds.lead': '快照、复原到基线、复制世界。',
    'worlds.comingSoon': '即将落实',

    // 设置（后续阶段落实）
    'settings.title': '设置',
    'settings.lead': '在总控里直接配，不用再进网站或编辑器翻。',
    'settings.media': '媒体图源',
    'settings.mediaDesc': 'HTTP 代理、Pixiv 登录、Pexels/Pinterest 各源 API key。',
    'settings.video': '视频工具',
    'settings.videoDesc': 'yt-dlp / ffmpeg 安装与镜像、B 站登录、视频引入。',
    'settings.llm': 'LLM 配置',
    'settings.llmDesc': '供应商 / 模型 / 参数、每家预算闸、用量看板。',
    'settings.studio': 'studio 偏好',
    'settings.studioDesc': '语言、启动时自动拉起哪些服务、日志缓冲大小。',
    'settings.comingSoon': '即将落实',

    'hint.externalRunning': '该端口已被 studio 之外的进程占用，无法在此停止；请到对应终端关闭。',
    'error.preloadMissing.title': '预加载未就绪',
    'error.preloadMissing.body': '请完全退出 studio，再重新运行 npm run dev:studio（改动 main/preload 后热重载可能未生效）。',
  },
  en: {
    'app.title': 'SocialSim Studio',
    'app.subtitle': 'Control Center',

    'lang.zh': '中文',
    'lang.en': 'English',

    'topbar.world': 'World',
    'topbar.noWorld': 'No active world',
    'topbar.startAll': 'Start all',
    'topbar.stopAll': 'Stop all',

    'nav.overview': 'Overview',
    'nav.worlds': 'Worlds',
    'nav.settings': 'Settings',

    'svc.server': 'Backend Server',
    'svc.server.desc': 'Fastify API · social DB',
    'svc.server.dep': 'Base service · the other three depend on it',
    'svc.client': 'Web Frontend',
    'svc.client.desc': 'Vite dev server',
    'svc.client.dep': 'Needs backend · players open it in a browser',
    'svc.simulator': 'Simulator',
    'svc.simulator.desc': 'ECS engine · control port',
    'svc.simulator.dep': 'Needs backend · single instance only',
    'svc.editor': 'World Editor',
    'svc.editor.desc': 'Electron editor · own window',
    'svc.editor.dep': 'Needs backend · opens in its own window',

    'status.stopped': 'Stopped',
    'status.starting': 'Starting',
    'status.running': 'Running',
    'status.crashed': 'Crashed',
    'status.external': 'External',

    'action.start': 'Start',
    'action.stop': 'Stop',
    'action.restart': 'Restart',
    'action.close': 'Close',
    'action.open': 'Open',

    'overview.title': 'Overview',
    'overview.lead': 'See the whole stack at a glance, start/stop in one click, manage each service.',
    'health.allRunning': 'All running',
    'health.allStopped': 'All stopped',
    'health.partial': 'Running · core services ready',
    'health.uptime': 'Uptime',
    'health.activeWorld': 'Active world',
    'health.site': 'Site',
    'section.base': 'Base service',
    'section.dependsBackend': 'Depends on backend',
    'port.label': 'Port',
    'port.backend': 'Backend',
    'port.lockedHint': 'Stop the service before changing its port',

    'log.title': 'Logs',
    'log.all': 'All',
    'log.empty': 'No logs yet',
    'log.autoscroll': 'Auto-scroll',
    'log.clear': 'Clear',
    'log.levelAll': 'All levels',
    'log.levelWarn': 'WARN+',
    'log.levelError': 'ERROR only',

    'worlds.title': 'Worlds',
    'worlds.lead': 'Snapshot, restore to baseline, copy worlds.',
    'worlds.comingSoon': 'Coming soon',

    'settings.title': 'Settings',
    'settings.lead': 'Configure right here — no need to dig into the site or editor.',
    'settings.media': 'Media sources',
    'settings.mediaDesc': 'HTTP proxy, Pixiv login, Pexels/Pinterest API keys.',
    'settings.video': 'Video tools',
    'settings.videoDesc': 'yt-dlp / ffmpeg install & mirrors, Bilibili login, video ingest.',
    'settings.llm': 'LLM config',
    'settings.llmDesc': 'Providers / models / params, per-provider budget, usage board.',
    'settings.studio': 'Studio preferences',
    'settings.studioDesc': 'Language, which services to auto-start, log buffer size.',
    'settings.comingSoon': 'Coming soon',

    'hint.externalRunning': 'This port is held by a process outside studio; stop it from that terminal.',
    'error.preloadMissing.title': 'Preload not ready',
    'error.preloadMissing.body': 'Fully quit studio, then run npm run dev:studio again (main/preload hot-reload may not have applied).',
  },
} as const;

export type Locale = keyof typeof messages;
export type MessageKey = keyof (typeof messages)['zh-CN'];
