export type MessageRole = 'user' | 'assistant' | 'pulse';

export interface ChatMessageItem {
  readonly id: string;
  readonly ts: number;
  readonly role: MessageRole;
  readonly text: string;
}

export interface MessagesPage {
  readonly messages: readonly ChatMessageItem[];
  readonly hasMore: boolean;
  readonly nextCursor?: number;
}

export interface PendingApproval {
  readonly id: string;
  readonly tool: string;
  readonly kind: 'core' | 'extension';
  readonly args: Record<string, unknown>;
  readonly ts: number;
}

export type ApprovalEvent =
  | { readonly state: 'requested'; readonly item: PendingApproval }
  | { readonly state: 'resolved'; readonly id: string; readonly decision: 'allow' | 'deny' };

export interface StreamDelta {
  readonly streamId: string;
  readonly delta: string;
}

export interface StreamToolStatus {
  readonly streamId: string;
  readonly name: string;
  readonly kind: 'core' | 'extension';
  readonly status: 'start' | 'done' | 'error';
}

export interface StreamHandlers {
  readonly onOpen: () => void;
  readonly onMessage: (msg: ChatMessageItem) => void;
  readonly onApproval?: (event: ApprovalEvent) => void;
  readonly onDelta?: (event: StreamDelta) => void;
  readonly onToolStatus?: (event: StreamToolStatus) => void;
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

const isRole = (v: unknown): v is MessageRole => v === 'user' || v === 'assistant' || v === 'pulse';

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

  async fetchMessages(limit = 6, until?: number): Promise<MessagesPage> {
    const q = new URLSearchParams({ limit: String(limit), ...(until !== undefined ? { until: String(until) } : {}) });
    const body = await this.request<Partial<MessagesPage>>(`/messages?${q}`);
    return {
      messages: Array.isArray(body.messages) ? body.messages : [],
      hasMore: body.hasMore === true,
      ...(typeof body.nextCursor === 'number' ? { nextCursor: body.nextCursor } : {}),
    };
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

  fetchApprovals = async (): Promise<readonly PendingApproval[]> => {
    const body = await this.request<{ pending?: unknown }>('/approvals', { timeoutMs: 5_000 });
    return Array.isArray(body.pending) ? (body.pending as PendingApproval[]) : [];
  };

  resolveApproval = async (id: string, allow: boolean): Promise<void> => {
    await this.request(`/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ allow }),
      timeoutMs: 5_000,
    });
  };

  async consumeStream(signal: AbortSignal, handlers: StreamHandlers): Promise<void> {
    const res = await fetch(`${this.baseUrl}/stream`, { headers: this.headers(), signal });
    if (!res.ok || !res.body) throw new ApiError(res.status, `SSE HTTP ${res.status}`);
    handlers.onOpen();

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
        const lines = frame.split(/\r?\n/);
        const eventName = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
        const data = lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
        if (!data) continue;
        try {
          if (eventName === 'approval') {
            const p = JSON.parse(data) as ApprovalEvent;
            if ((p.state === 'requested' && p.item?.id) || (p.state === 'resolved' && p.id)) handlers.onApproval?.(p);
            continue;
          }
          if (eventName === 'delta') {
            const p = JSON.parse(data) as Partial<StreamDelta>;
            if (typeof p.streamId === 'string' && typeof p.delta === 'string') handlers.onDelta?.({ streamId: p.streamId, delta: p.delta });
            continue;
          }
          if (eventName === 'tool') {
            const p = JSON.parse(data) as Partial<StreamToolStatus>;
            if (typeof p.streamId === 'string' && typeof p.name === 'string' && (p.kind === 'core' || p.kind === 'extension') && (p.status === 'start' || p.status === 'done' || p.status === 'error')) {
              handlers.onToolStatus?.({ streamId: p.streamId, name: p.name, kind: p.kind, status: p.status });
            }
            continue;
          }
          const p = JSON.parse(data) as Partial<ChatMessageItem>;
          if (typeof p.id === 'string' && typeof p.ts === 'number' && isRole(p.role) && typeof p.text === 'string') {
            handlers.onMessage({ id: p.id, ts: p.ts, role: p.role, text: p.text });
          }
        } catch {
          // 忽略异常单帧
        }
      }
    }
  }
}
