import type { KeroEvent } from '@kero/shared';

export interface ServerApiOptions {
  readonly serverUrl: string;
  readonly token?: string;
}

export interface StreamMessage {
  readonly id: string;
  readonly ts: number;
  readonly type: string;
  readonly text: string;
}

/** 对接 apps/server HTTP 与 SSE 接口的轻量客户端。 */
export class ServerApi {
  private readonly baseUrl: string;
  private readonly token: string | undefined;

  constructor(options: ServerApiOptions) {
    this.baseUrl = options.serverUrl.replace(/\/$/, '');
    this.token = options.token;
  }

  private headers(json = false): Record<string, string> {
    const out: Record<string, string> = {};
    if (json) out['Content-Type'] = 'application/json';
    if (this.token) out['Authorization'] = `Bearer ${this.token}`;
    return out;
  }

  async checkHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(3_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async fetchEvents(type: string, limit = 50): Promise<readonly KeroEvent[]> {
    const url = `${this.baseUrl}/events?type=${encodeURIComponent(type)}&order=desc&limit=${limit}`;
    const res = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { events?: unknown };
    return Array.isArray(body.events) ? (body.events as KeroEvent[]) : [];
  }

  async sendChat(text: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ text, source: 'desktop-pet' }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { reply?: unknown; error?: unknown };
    if (!res.ok) {
      throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
    }
    if (typeof body.reply !== 'string') throw new Error('响应格式异常');
    return body.reply;
  }

  async getPulse(): Promise<boolean> {
    const res = await fetch(`${this.baseUrl}/pulse`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { enabled?: unknown };
    return body.enabled === true;
  }

  async setPulse(enabled: boolean, timeoutMs = 5_000): Promise<boolean> {
    const res = await fetch(`${this.baseUrl}/pulse`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ enabled }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { enabled?: unknown };
    return body.enabled === true;
  }

  async consumeStream(
    signal: AbortSignal,
    onOpen: () => void,
    onMessage: (message: StreamMessage) => void,
  ): Promise<void> {
    const res = await fetch(`${this.baseUrl}/stream`, {
      headers: this.headers(),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`SSE HTTP ${res.status}`);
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
        const dataLines = frame
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).trim());
        if (dataLines.length === 0) continue;

        try {
          const parsed = JSON.parse(dataLines.join('\n')) as Partial<StreamMessage>;
          if (
            typeof parsed.id === 'string' &&
            typeof parsed.ts === 'number' &&
            typeof parsed.type === 'string' &&
            typeof parsed.text === 'string'
          ) {
            onMessage({
              id: parsed.id,
              ts: parsed.ts,
              type: parsed.type,
              text: parsed.text,
            });
          }
        } catch {
          // 忽略格式异常的单帧
        }
      }
    }
  }
}
