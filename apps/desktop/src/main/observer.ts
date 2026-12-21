import type { NewEvent } from '@kero/shared';

export interface ActiveWindow {
  readonly app: string;
  readonly title: string;
}

export interface WindowObserverOptions {
  readonly serverUrl: string;
  readonly token?: string;
  readonly source?: string;
  readonly pollIntervalMs?: number;
  readonly idleThresholdSec?: number;
  readonly ignoreApps?: readonly string[];
  readonly maxBuffer?: number;
  readonly getActiveWindow: () => ActiveWindow | null;
  readonly getIdleSeconds: () => number;
}

const DEFAULT_IGNORE_APPS = [
  '1password.exe',
  'keepass.exe',
  'keepassxc.exe',
  'bitwarden.exe',
  'lockapp.exe',
];

const DEFAULT_SOURCE = 'windows-observer';
const DEFAULT_POLL_MS = 3_000;
const DEFAULT_IDLE_SEC = 300;
const DEFAULT_MAX_BUFFER = 100;

/** 观察前台窗口与空闲状态：变化才记，忽略黑名单，断连时短暂缓冲。 */
export class WindowObserver {
  private readonly serverUrl: string;
  private readonly token: string | undefined;
  private readonly source: string;
  private readonly pollIntervalMs: number;
  private readonly idleThresholdSec: number;
  private readonly ignoreApps: Set<string>;
  private readonly maxBuffer: number;
  private readonly getActiveWindow: () => ActiveWindow | null;
  private readonly getIdleSeconds: () => number;

  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  private lastWindow: ActiveWindow | null = null;
  private isIdle = false;
  private lastIdleSec = 0;
  private offline = false;
  private readonly buffer: NewEvent[] = [];

  constructor(options: WindowObserverOptions) {
    this.serverUrl = options.serverUrl.replace(/\/$/, '');
    this.token = options.token;
    this.source = options.source ?? DEFAULT_SOURCE;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_MS;
    this.idleThresholdSec = options.idleThresholdSec ?? DEFAULT_IDLE_SEC;
    this.ignoreApps = new Set(
      [...DEFAULT_IGNORE_APPS, ...(options.ignoreApps ?? [])].map((name) => name.toLowerCase()),
    );
    this.maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
    this.getActiveWindow = options.getActiveWindow;
    this.getIdleSeconds = options.getIdleSeconds;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      this.collect();
      await this.flush();
    } finally {
      this.polling = false;
    }
  }

  private collect(): void {
    const idleSec = this.getIdleSeconds();

    if (idleSec >= this.idleThresholdSec) {
      this.lastIdleSec = idleSec;
      if (!this.isIdle) {
        this.isIdle = true;
        this.enqueue({ type: 'user.idle', source: this.source, data: { idleSec } });
      }
      return;
    }

    if (this.isIdle) {
      const awaySec = this.lastIdleSec;
      this.isIdle = false;
      this.lastIdleSec = 0;
      this.lastWindow = null;
      this.enqueue({ type: 'user.active', source: this.source, data: { idleSec: awaySec } });
    }

    const win = this.getActiveWindow();
    if (!win || !win.title.trim()) return;
    if (this.ignoreApps.has(win.app.toLowerCase())) return;

    if (this.lastWindow && this.lastWindow.app === win.app && this.lastWindow.title === win.title) {
      return;
    }

    this.lastWindow = win;
    this.enqueue({
      type: 'window.focused',
      source: this.source,
      data: { app: win.app, title: win.title },
    });
  }

  private enqueue(event: NewEvent): void {
    const stamped: NewEvent = { ...event, ts: event.ts ?? Date.now() };
    this.buffer.push(stamped);
    if (this.buffer.length > this.maxBuffer) {
      this.buffer.splice(0, this.buffer.length - this.maxBuffer);
    }
  }

  private async flush(): Promise<void> {
    if (this.buffer.length === 0) return;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    while (this.buffer.length > 0) {
      const next = this.buffer[0]!;
      try {
        const res = await fetch(`${this.serverUrl}/events`, {
          method: 'POST',
          headers,
          body: JSON.stringify(next),
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        this.buffer.shift();
        if (this.offline) {
          this.offline = false;
          console.log('[kero-observer] 已重新连上服务端，继续上报。');
        }
      } catch (err: unknown) {
        if (!this.offline) {
          this.offline = true;
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[kero-observer] 暂时连不上服务端 (${message})，事件将在内存中暂存（最多 ${this.maxBuffer} 条）。`);
        }
        break;
      }
    }
  }
}
