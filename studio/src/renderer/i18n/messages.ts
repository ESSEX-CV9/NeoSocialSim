/** Studio 界面文案表。中英双语，组件只引 key（禁止硬编码文案，见 memory i18n-mandatory-never-hardcode-locale）。 */

export const messages = {
  'zh-CN': {
    'app.title': 'SocialSim Studio',
    'app.subtitle': '总控台',

    'lang.zh': '中文',
    'lang.en': 'English',

    'svc.server': '后端服务器',
    'svc.server.desc': 'Fastify API',
    'svc.client': '前端网站',
    'svc.client.desc': 'Vite 开发服务器',
    'svc.simulator': '模拟器',
    'svc.simulator.desc': 'ECS 模拟引擎 · 控制口',
    'svc.editor': '世界编辑器',
    'svc.editor.desc': 'Electron 编辑器 · 后端',

    'port.label': '端口',
    'port.lockedHint': '运行中不能改端口，先停止该服务',

    'status.stopped': '未启动',
    'status.starting': '启动中',
    'status.running': '运行中',
    'status.crashed': '异常退出',
    'status.external': '外部运行中',

    'action.start': '启动',
    'action.stop': '停止',
    'action.restart': '重启',
    'action.openWeb': '打开网站',

    'log.title': '日志',
    'log.empty': '暂无日志',
    'log.autoscroll': '自动滚动',
    'log.clear': '清空',

    'hint.externalRunning': '该端口已被 studio 之外的进程占用，无法在此停止；请到对应终端关闭。',
    'error.preloadMissing.title': '预加载未就绪',
    'error.preloadMissing.body': '请完全退出 studio，再重新运行 npm run dev:studio（改动 main/preload 后热重载可能未生效）。',
  },
  en: {
    'app.title': 'SocialSim Studio',
    'app.subtitle': 'Control Center',

    'lang.zh': '中文',
    'lang.en': 'English',

    'svc.server': 'Backend Server',
    'svc.server.desc': 'Fastify API',
    'svc.client': 'Web Frontend',
    'svc.client.desc': 'Vite dev server',
    'svc.simulator': 'Simulator',
    'svc.simulator.desc': 'ECS engine · control',
    'svc.editor': 'World Editor',
    'svc.editor.desc': 'Electron editor · backend',

    'port.label': 'Port',
    'port.lockedHint': 'Stop the service before changing its port',

    'status.stopped': 'Stopped',
    'status.starting': 'Starting',
    'status.running': 'Running',
    'status.crashed': 'Crashed',
    'status.external': 'External',

    'action.start': 'Start',
    'action.stop': 'Stop',
    'action.restart': 'Restart',
    'action.openWeb': 'Open Site',

    'log.title': 'Logs',
    'log.empty': 'No logs yet',
    'log.autoscroll': 'Auto-scroll',
    'log.clear': 'Clear',

    'hint.externalRunning': 'This port is held by a process outside studio; stop it from that terminal.',
    'error.preloadMissing.title': 'Preload not ready',
    'error.preloadMissing.body': 'Fully quit studio, then run npm run dev:studio again (main/preload hot-reload may not have applied).',
  },
} as const;

export type Locale = keyof typeof messages;
export type MessageKey = keyof (typeof messages)['zh-CN'];
