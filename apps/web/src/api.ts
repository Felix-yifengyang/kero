export interface KeroEvent {
  readonly id: string;
  readonly ts: number;
  readonly type: string;
  readonly source: string;
  readonly data: unknown;
}

export interface StreamMessage {
  readonly id: string;
  readonly ts: number;
  readonly type: string;
  readonly text: string;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const resolveServerUrl = () =>
  (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');

export class KeroApi {
  private readonly baseUrl: string;
  private readonly token: string | undefined;

  constructor(options: { serverUrl: string; token?: string }) {
    this.baseUrl = options.serverUrl.replace(/\/$/, '');
    this.token = options.token?.trim() || undefined;
  }

  private headers(json = false): Record<string, string> {
    return {
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async request<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    const { timeoutMs = 8_000, ...rest } = init;
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...rest,
      headers: this.headers(typeof rest.body === 'string'),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (!res.ok) throw new ApiError(res.status, typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
    return body as T;
  }

  async fetchEvents(type: string, limit = 6, until?: number): Promise<readonly KeroEvent[]> {
    const q = new URLSearchParams({ type, order: 'desc', limit: String(limit), ...(until !== undefined ? { until: String(until) } : {}) });
    const body = await this.request<{ events?: unknown }>(`/events?${q}`);
    return Array.isArray(body.events) ? (body.events as KeroEvent[]) : [];
  }

  async sendChat(text: string): Promise<string> {
    const body = await this.request<{ reply?: unknown }>('/chat', {
      method: 'POST',
      body: JSON.stringify({ text, source: 'web' }),
      timeoutMs: 120_000,
    });
    if (typeof body.reply !== 'string') throw new Error('响应格式异常');
    return body.reply;
  }

  getPulse = async () => (await this.request<{ enabled?: unknown }>('/pulse', { timeoutMs: 5_000 })).enabled === true;

  setPulse = async (enabled: boolean) =>
    (await this.request<{ enabled?: unknown }>('/pulse', { method: 'POST', body: JSON.stringify({ enabled }), timeoutMs: 5_000 })).enabled === true;

  async consumeStream(signal: AbortSignal, onOpen: () => void, onMessage: (msg: StreamMessage) => void): Promise<void> {
    const res = await fetch(`${this.baseUrl}/stream`, { headers: this.headers(), signal });
    if (!res.ok || !res.body) throw new ApiError(res.status, `SSE HTTP ${res.status}`);
    onOpen();

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (!data) continue;
        try {
          const p = JSON.parse(data) as Partial<StreamMessage>;
          if (typeof p.id === 'string' && typeof p.ts === 'number' && typeof p.type === 'string' && typeof p.text === 'string') {
            onMessage({ id: p.id, ts: p.ts, type: p.type, text: p.text });
          }
        } catch {
          // 忽略异常单帧
        }
      }
    }
  }
}
