export interface KeroEvent {
  readonly id: string;
  readonly ts: number;
  readonly type: string;
  readonly source: string;
  readonly data: unknown;
  readonly cause?: string;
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

export interface KeroApiOptions {
  readonly serverUrl: string;
  readonly token?: string;
}

export function resolveServerUrl(): string {
  const fromEnv = import.meta.env.VITE_KERO_SERVER_URL?.trim();
  const base = fromEnv || 'http://127.0.0.1:3210';
  return base.replace(/\/$/, '');
}

export class KeroApi {
  private readonly baseUrl: string;
  private readonly token: string | undefined;

  constructor(options: KeroApiOptions) {
    this.baseUrl = options.serverUrl.replace(/\/$/, '');
    this.token = options.token?.trim() || undefined;
  }

  private headers(json = false): Record<string, string> {
    const out: Record<string, string> = {};
    if (json) out['Content-Type'] = 'application/json';
    if (this.token) out['Authorization'] = `Bearer ${this.token}`;
    return out;
  }

  async fetchEvents(type: string, limit = 6, until?: number): Promise<readonly KeroEvent[]> {
    const params = new URLSearchParams({
      type,
      order: 'desc',
      limit: String(limit),
    });
    if (until !== undefined) {
      params.set('until', String(until));
    }
    const url = `${this.baseUrl}/events?${params.toString()}`;
    const res = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
    const body = (await res.json()) as { events?: unknown };
    return Array.isArray(body.events) ? (body.events as KeroEvent[]) : [];
  }

  async sendChat(text: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ text, source: 'web' }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => ({}))) as { reply?: unknown; error?: unknown };
    if (!res.ok) {
      throw new ApiError(
        res.status,
        typeof body.error === 'string' ? body.error : `HTTP ${res.status}`,
      );
    }
    if (typeof body.reply !== 'string') {
      throw new Error('响应格式异常');
    }
    return body.reply;
  }

  async getPulse(): Promise<boolean> {
    const res = await fetch(`${this.baseUrl}/pulse`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
    const body = (await res.json()) as { enabled?: unknown };
    return body.enabled === true;
  }

  async setPulse(enabled: boolean): Promise<boolean> {
    const res = await fetch(`${this.baseUrl}/pulse`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({ enabled }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      throw new ApiError(res.status, `HTTP ${res.status}`);
    }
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
    if (!res.ok || !res.body) {
      throw new ApiError(res.status, `SSE HTTP ${res.status}`);
    }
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
