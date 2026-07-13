import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import {
  SERVICES,
  type ServiceId,
  type ServiceStatus,
  type StatusPayload,
  type LogPayload,
  type PortMap,
} from './types';

/** 受管服务 → 根 package.json 的 dev 脚本。只跑现有脚本（单一事实源），不自己拼 tsx/vite 命令。
 *  editor 不在受管列表（它就是 App 本身），此表不含 editor。 */
const DEV_SCRIPTS: Record<'server' | 'client' | 'simulator', string> = {
  server: 'dev:server',
  client: 'dev:client',
  simulator: 'dev:simulator',
};

const LOG_CAP = 1000; // 每服务日志环形缓冲上限（行/块）

interface ServiceState {
  id: ServiceId;
  port: number;
  child: ChildProcess | null;
  status: ServiceStatus;
  external: boolean;
  /** 主动停止标记：避免 kill 触发的 exit 被当成异常退出（crashed）。 */
  stopping: boolean;
  logs: string[];
  pollTimer: ReturnType<typeof setInterval> | null;
}

interface Emit {
  status: (p: StatusPayload) => void;
  log: (p: LogPayload) => void;
}

/**
 * 给受管子进程的环境：从 App（Electron 主进程）环境里洗掉 electron 注入的变量，
 * 让子进程像从干净终端起脚本一样启动。尤其 ELECTRON_RENDERER_URL 若泄漏进子进程会误导它。
 */
export function cleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('ELECTRON_')) continue;
    env[k] = v;
  }
  return env;
}

/**
 * 按端口配置给某个服务注入环境变量：让它绑对的口、去对的地方找别人。
 * 覆盖的正是各服务 config 里读的那些变量（见 server/simulator/editor 的 config），默认值本就一致。
 * editor 分支供主进程 fork 编辑器后端时复用（虽不受进程管家管，环境注入口径一致）。
 */
export function serviceEnv(id: ServiceId, ports: PortMap, serveClient = false): NodeJS.ProcessEnv {
  const api = `http://127.0.0.1:${ports.server}`;
  const control = `http://127.0.0.1:${ports.simulator}`;
  const trace = `http://127.0.0.1:${ports.editor}`;
  const web = `http://localhost:${ports.client}`;
  switch (id) {
    case 'server':
      // serveClient 时让后端静态托管前端网站（打包正路），网站即在 server 端口上。
      return { PORT: String(ports.server), ...(serveClient ? { SOCIALSIM_SERVE_CLIENT: '1' } : {}) };
    case 'client':
      // vite 端口 + /api 代理目标（vite.config 读这两个变量）。
      return { SOCIALSIM_WEB_PORT: String(ports.client), SOCIALSIM_API_URL: api };
    case 'simulator':
      return { SOCIALSIM_CONTROL_PORT: String(ports.simulator), SOCIALSIM_API_URL: api, SOCIALSIM_TRACE_SINK_URL: trace };
    case 'editor':
      return { EDITOR_BACKEND_PORT: String(ports.editor), SOCIALSIM_API_URL: api, SOCIALSIM_CONTROL_URL: control, SOCIALSIM_WEB_URL: web };
    default:
      return {};
  }
}

/** 从最近日志里揪出最可能的报错行，附到"进程退出"提示后面——否则崩溃原因常被请求日志刷屏淹没。 */
function findExitReason(logs: string[]): string | null {
  const lines = logs.slice(-40).join('').split('\n').map((l) => l.trim()).filter(Boolean);
  const pat = /(error|EADDRINUSE|in use|cannot|failed|not found|refused|is not|undefined)/i;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith('[app]') && pat.test(line)) return line.slice(0, 200);
  }
  return null;
}

/** 探测本机端口是否有人监听（判断服务起没起 / 是否已被外部占用）。 */
function probePort(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((res) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      res(v);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

/** 杀掉子进程整棵进程树。Windows 走 taskkill /T（shell 起的 npm→node 不是直接子进程，普通 kill 杀不到）。 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid == null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    // POSIX：spawn 时 detached=true 使子进程自成进程组，-pid 杀整组。
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 已死 */
      }
    }
  }
}

/**
 * 进程管家：拉起 / 停止 / 重启受管服务（server/client/simulator），跟踪状态、缓冲日志、退出时清理。
 * 单实例约束由"启动前探端口"承担——端口已被占用即视为外部运行，不重复起（尤其 simulator，见 memory single-simulator-instance-only）。
 * 端口取自 getPorts()（App 的可编辑配置），每次启动/探活现取，改了端口重启即生效。
 */
export class ProcessManager {
  private states = new Map<ServiceId, ServiceState>();

  constructor(
    private repoRoot: string,
    private emit: Emit,
    private getPorts: () => PortMap,
    /** 后端是否托管前端网站——决定给 server 注入 SOCIALSIM_SERVE_CLIENT，且 startAll 是否顺带起 client(vite)。 */
    private getServeClient: () => boolean = () => false,
  ) {
    for (const svc of SERVICES) {
      this.states.set(svc.id, {
        id: svc.id,
        port: this.getPorts()[svc.id],
        child: null,
        status: 'stopped',
        external: false,
        stopping: false,
        logs: [],
        pollTimer: null,
      });
    }
  }

  getStatuses(): StatusPayload[] {
    return [...this.states.values()].map((s) => ({ id: s.id, status: s.status, external: s.external }));
  }

  getLogs(id: ServiceId): string[] {
    return this.states.get(id)?.logs ?? [];
  }

  statusOf(id: ServiceId): { status: ServiceStatus; external: boolean } | null {
    const s = this.states.get(id);
    return s ? { status: s.status, external: s.external } : null;
  }

  /** 停止某服务并等它真正退出（供"先停模拟器再操作"用）。外部占用/已停立即返回。 */
  stopAndWait(id: ServiceId, timeoutMs = 6000): Promise<void> {
    const s = this.states.get(id);
    if (!s || !s.child) {
      this.stop(id);
      return Promise.resolve();
    }
    const child = s.child;
    return new Promise((res) => {
      const done = () => res();
      const timer = setTimeout(done, timeoutMs);
      child.once('exit', () => {
        clearTimeout(timer);
        setTimeout(done, 300); // 给操作系统释放文件句柄留一点时间
      });
      this.stop(id);
    });
  }

  async start(id: ServiceId): Promise<void> {
    const s = this.states.get(id);
    if (!s) return; // 非受管服务（如 editor）无状态，直接忽略
    if (s.child || s.status === 'starting' || s.status === 'running') return;

    const ports = this.getPorts();
    s.port = ports[id];

    // 端口已被占用：可能是作者自己在终端起了 dev 脚本，或（simulator）已有一个实例。不重复起。
    if (await probePort(s.port)) {
      s.external = true;
      this.pushLog(s, `[app] 端口 ${s.port} 已被占用，可能已在别处运行；未重复启动。\n`);
      this.setStatus(s, 'running');
      return;
    }
    s.external = false;

    const script = DEV_SCRIPTS[id as 'server' | 'client' | 'simulator'];
    if (!script) return; // 无对应 dev 脚本（不应发生）
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npm, ['run', script], {
      cwd: this.repoRoot,
      // Windows：spawn .cmd 需 shell（新版 Node 安全策略）；windowsHide 压掉 shell 弹出的 cmd 控制台窗口。
      shell: process.platform === 'win32',
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...cleanChildEnv(), ...serviceEnv(id, ports, this.getServeClient()) },
    });
    s.child = child;
    s.stopping = false;
    this.setStatus(s, 'starting');
    this.pushLog(s, `[app] 启动 ${script}（端口 ${s.port} · pid ${child.pid ?? '?'}）\n`);

    child.stdout?.on('data', (d: Buffer) => this.pushLog(s, d.toString()));
    child.stderr?.on('data', (d: Buffer) => this.pushLog(s, d.toString()));
    child.on('exit', (code) => {
      if (s.pollTimer) {
        clearInterval(s.pollTimer);
        s.pollTimer = null;
      }
      s.child = null;
      const wasStopping = s.stopping;
      s.stopping = false;
      this.setStatus(s, wasStopping ? 'stopped' : 'crashed');
      const reason = wasStopping ? null : findExitReason(s.logs);
      this.pushLog(s, `[app] 进程退出（code ${code ?? '?'}）${reason ? ` — ${reason}` : ''}\n`);
    });

    // 轮询端口，从 starting 翻到 running；探不到端口的服务在超时后兜底标 running，避免卡在 starting。
    let tries = 0;
    s.pollTimer = setInterval(async () => {
      tries += 1;
      if (s.status !== 'starting' || !s.child) {
        if (s.pollTimer) clearInterval(s.pollTimer);
        s.pollTimer = null;
        return;
      }
      if ((await probePort(s.port)) || tries > 60) {
        if (s.pollTimer) clearInterval(s.pollTimer);
        s.pollTimer = null;
        if (s.child) this.setStatus(s, 'running');
      }
    }, 1000);
  }

  stop(id: ServiceId): void {
    const s = this.states.get(id);
    if (!s) return;
    if (s.external) {
      // 不拥有外部进程，无法安全停止；仅把状态复位为未启动供再次接管。
      s.external = false;
      this.setStatus(s, 'stopped');
      return;
    }
    if (!s.child) return;
    s.stopping = true;
    if (s.pollTimer) {
      clearInterval(s.pollTimer);
      s.pollTimer = null;
    }
    killTree(s.child);
  }

  async restart(id: ServiceId): Promise<void> {
    const s = this.states.get(id);
    if (!s) return;
    if (s.child) {
      // 停 → 等 exit → 再起。用一次性 exit 监听串起来，避免抢在旧进程释放端口前重起。
      await new Promise<void>((res) => {
        s.child?.once('exit', () => setTimeout(res, 300));
        this.stop(id);
      });
    }
    await this.start(id);
  }

  /** 全部启动：后端先起（其余都依赖它），稍候再并起 simulator（+ 未由后端托管时的 client/vite）。 */
  async startAll(): Promise<void> {
    await this.start('server');
    await new Promise((r) => setTimeout(r, 1500));
    // 后端托管前端时不再单独起 vite；否则起 client(vite) 供热重载开发。
    const rest = this.getServeClient() ? [this.start('simulator')] : [this.start('client'), this.start('simulator')];
    await Promise.all(rest);
  }

  /** 全部停止（界面按钮 / 退出 App）：杀掉所有拥有的子进程（外部占用的不动）。 */
  stopAll(): void {
    for (const s of this.states.values()) {
      if (s.child) {
        s.stopping = true;
        killTree(s.child);
      }
    }
  }

  private setStatus(s: ServiceState, status: ServiceStatus): void {
    s.status = status;
    this.emit.status({ id: s.id, status, external: s.external });
  }

  private pushLog(s: ServiceState, chunk: string): void {
    s.logs.push(chunk);
    if (s.logs.length > LOG_CAP) s.logs.splice(0, s.logs.length - LOG_CAP);
    this.emit.log({ id: s.id, chunk });
  }
}
