export type MessageRole = 'user' | 'assistant' | 'pulse';
export interface ChatMessageItem { readonly id: string; readonly ts: number; readonly role: MessageRole; readonly text: string }
export interface MessagesPage { readonly messages: readonly ChatMessageItem[]; readonly hasMore: boolean; readonly nextCursor?: number }
export interface PendingApproval { readonly id: string; readonly tool: string; readonly kind: 'core' | 'extension'; readonly args: Record<string, unknown>; readonly ts: number }
export type ApprovalEvent =
  | { readonly state: 'requested'; readonly item: PendingApproval }
  | { readonly state: 'resolved'; readonly id: string; readonly decision: 'allow' | 'deny' };
export interface StreamDelta { readonly streamId: string; readonly delta: string }
export interface StreamToolStatus { readonly streamId: string; readonly name: string; readonly kind: 'core' | 'extension'; readonly status: 'start' | 'done' | 'error' }

export interface StreamHandlers {
  readonly onOpen: () => void;
  readonly onMessage: (msg: ChatMessageItem) => void;
  readonly onApproval?: (event: ApprovalEvent) => void;
  readonly onDelta?: (event: StreamDelta) => void;
  readonly onToolStatus?: (event: StreamToolStatus) => void;
  readonly onEvent?: (eventName: string, data: unknown) => void;
}

export type EditableFileName = 'MEMORY.md' | 'SOUL.md' | 'RULES.md';
export interface ProbeResult { readonly ok: boolean; readonly ms?: number; readonly name?: string; readonly enabled?: boolean; readonly error?: string }
export interface HealthReport { readonly ok: boolean; readonly db: ProbeResult; readonly llm: ProbeResult; readonly judge: ProbeResult; readonly search: ProbeResult }
export interface TaskItem {
  readonly id: string; readonly title: string; readonly prompt: string; readonly runAt: number;
  readonly intervalMs?: number; readonly scope: 'main' | 'isolated'; readonly status: 'pending' | 'done' | 'failed' | 'cancelled'; readonly error?: string;
}

export interface ClientSettings { readonly serverUrl: string; readonly token: string }
export const CLIENT_SETTINGS_KEYS = { serverUrl: 'kero_server_url', token: 'kero_token' } as const;
export const DEFAULT_SERVER_URL = 'http://127.0.0.1:3210';

export const sortMessages = (xs: readonly ChatMessageItem[]): ChatMessageItem[] =>
  [...xs].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
export const mergeMessages = (prev: readonly ChatMessageItem[], incoming: readonly ChatMessageItem[]): ChatMessageItem[] =>
  sortMessages(Array.from(new Map([...incoming, ...prev].map((i) => [i.id, i])).values()));
export const formatTime = (ts: number): string =>
  new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function loadClientSettings(defaultUrl: string): ClientSettings {
  const fallback = defaultUrl.replace(/\/$/, '');
  try {
    const serverUrl = (localStorage.getItem(CLIENT_SETTINGS_KEYS.serverUrl)?.trim() || fallback).replace(/\/$/, '');
    const token = localStorage.getItem(CLIENT_SETTINGS_KEYS.token) ?? '';
    return { serverUrl, token };
  } catch {
    return { serverUrl: fallback, token: '' };
  }
}

export function saveClientSettings(settings: ClientSettings): ClientSettings {
  const clean = { serverUrl: settings.serverUrl.trim().replace(/\/$/, ''), token: settings.token.trim() };
  try {
    if (clean.serverUrl) localStorage.setItem(CLIENT_SETTINGS_KEYS.serverUrl, clean.serverUrl);
    else localStorage.removeItem(CLIENT_SETTINGS_KEYS.serverUrl);
    if (clean.token) localStorage.setItem(CLIENT_SETTINGS_KEYS.token, clean.token);
    else localStorage.removeItem(CLIENT_SETTINGS_KEYS.token);
  } catch {}
  return clean;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const isRole = (v: unknown): v is MessageRole => v === 'user' || v === 'assistant' || v === 'pulse';

export class KeroApi {
  private readonly baseUrl: string;
  private readonly token: string | undefined;

  constructor(options: { serverUrl: string; token?: string }) {
    this.baseUrl = options.serverUrl.replace(/\/$/, '');
    this.token = options.token?.trim() || undefined;
  }

  private headers(json = false): Record<string, string> {
    return { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) };
  }

  async request<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
    const { timeoutMs = 8_000, ...rest } = init;
    const res = await fetch(`${this.baseUrl}${path}`, { ...rest, headers: this.headers(typeof rest.body === 'string'), signal: AbortSignal.timeout(timeoutMs) });
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (!res.ok) throw new ApiError(res.status, typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
    return body as T;
  }

  async fetchMessages(limit = 6, until?: number): Promise<MessagesPage> {
    const q = new URLSearchParams({ limit: String(limit), ...(until !== undefined ? { until: String(until) } : {}) });
    const body = await this.request<Partial<MessagesPage>>(`/messages?${q}`);
    return { messages: Array.isArray(body.messages) ? body.messages : [], hasMore: body.hasMore === true, ...(typeof body.nextCursor === 'number' ? { nextCursor: body.nextCursor } : {}) };
  }

  async sendChat(text: string, source = 'web'): Promise<string> {
    const body = await this.request<{ reply?: unknown }>('/chat', { method: 'POST', body: JSON.stringify({ text, source }), timeoutMs: 120_000 });
    if (typeof body.reply !== 'string') throw new Error('响应格式异常');
    return body.reply;
  }

  getPulse = async () => (await this.request<{ enabled?: unknown }>('/pulse', { timeoutMs: 5_000 })).enabled === true;
  setPulse = async (enabled: boolean) => (await this.request<{ enabled?: unknown }>('/pulse', { method: 'POST', body: JSON.stringify({ enabled }), timeoutMs: 5_000 })).enabled === true;
  fetchApprovals = async (): Promise<readonly PendingApproval[]> => { const b = await this.request<{ pending?: unknown }>('/approvals', { timeoutMs: 5_000 }); return Array.isArray(b.pending) ? (b.pending as PendingApproval[]) : []; };
  resolveApproval = async (id: string, allow: boolean): Promise<void> => { await this.request(`/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ allow }), timeoutMs: 5_000 }); };

  async fetchHealth(fresh = false): Promise<HealthReport> {
    const res = await fetch(`${this.baseUrl}/health${fresh ? '?fresh=1' : ''}`, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => null)) as (Partial<HealthReport> & { error?: unknown }) | null;
    if ((res.ok || res.status === 503) && body?.db && body.llm && body.judge && body.search) return body as HealthReport;
    throw new ApiError(res.status, typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`);
  }

  fetchTasks = async (): Promise<readonly TaskItem[]> => { const b = await this.request<{ tasks?: unknown }>('/tasks', { timeoutMs: 5_000 }); return Array.isArray(b.tasks) ? (b.tasks as TaskItem[]) : []; };
  cancelTask = async (id: string) => { await this.request(`/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', timeoutMs: 5_000 }); };
  fetchFile = async (name: EditableFileName) => { const b = await this.request<{ content?: unknown }>(`/files/${encodeURIComponent(name)}`, { timeoutMs: 5_000 }); return typeof b.content === 'string' ? b.content : ''; };
  saveFile = async (name: EditableFileName, content: string) => { await this.request(`/files/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ content }) }); };

  async streamWithRetry(
    signal: AbortSignal,
    handlers: StreamHandlers,
    hooks: { readonly onError?: (err: unknown) => 'stop' | void; readonly onReconnect?: () => void } = {},
  ): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      try {
        await this.consumeStream(signal, {
          ...handlers,
          onOpen: () => { attempt = 0; handlers.onOpen(); },
        });
      } catch (err) {
        if (signal.aborted) return;
        if (hooks.onError?.(err) === 'stop') return;
      }
      if (signal.aborted) return;
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); resolve(); };
        const t = setTimeout(done, Math.min(1000 * 2 ** attempt++, 10_000));
        signal.addEventListener('abort', done, { once: true });
      });
      if (!signal.aborted) hooks.onReconnect?.();
    }
  }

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
          if (eventName === 'approval') { const p = JSON.parse(data) as ApprovalEvent; if ((p.state === 'requested' && p.item?.id) || (p.state === 'resolved' && p.id)) handlers.onApproval?.(p); continue; }
          if (eventName === 'delta') { const p = JSON.parse(data) as Partial<StreamDelta>; if (typeof p.streamId === 'string' && typeof p.delta === 'string') handlers.onDelta?.({ streamId: p.streamId, delta: p.delta }); continue; }
          if (eventName === 'tool') {
            const p = JSON.parse(data) as Partial<StreamToolStatus>;
            if (typeof p.streamId === 'string' && typeof p.name === 'string' && (p.kind === 'core' || p.kind === 'extension') && (p.status === 'start' || p.status === 'done' || p.status === 'error')) {
              handlers.onToolStatus?.({ streamId: p.streamId, name: p.name, kind: p.kind, status: p.status });
            }
            continue;
          }
          if (eventName) { handlers.onEvent?.(eventName, JSON.parse(data)); continue; }
          const p = JSON.parse(data) as Partial<ChatMessageItem>;
          if (typeof p.id === 'string' && typeof p.ts === 'number' && isRole(p.role) && typeof p.text === 'string') handlers.onMessage({ id: p.id, ts: p.ts, role: p.role, text: p.text });
        } catch {}
      }
    }
  }
}
