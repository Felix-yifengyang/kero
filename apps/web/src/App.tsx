import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiError, KeroApi, type KeroEvent, resolveServerUrl } from './api.ts';

type Role = 'user' | 'assistant' | 'pulse';
type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';

interface ChatItem {
  readonly id: string;
  readonly ts: number;
  readonly role: Role;
  readonly text: string;
}

const TOKEN_KEY = 'kero_token';
const PAGE_SIZE = 6;
const MAX_EMPTY_HOPS = 5;

function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // 忽略存储限制
  }
}

function extractSpokenText(event: KeroEvent): string | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const record = event.data as Record<string, unknown>;
  if (event.type === 'pulse.ran' && record['spoke'] !== true) return undefined;
  return typeof record['text'] === 'string' ? record['text'] : undefined;
}

function toChatItem(event: KeroEvent): ChatItem | undefined {
  const text = extractSpokenText(event);
  if (text === undefined) return undefined;
  if (event.type === 'user.said') {
    return { id: event.id, ts: event.ts, role: 'user', text };
  }
  if (event.type === 'agent.replied') {
    return { id: event.id, ts: event.ts, role: 'assistant', text };
  }
  if (event.type === 'pulse.ran') {
    return { id: event.id, ts: event.ts, role: 'pulse', text };
  }
  return undefined;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function sortItems(items: ChatItem[]): ChatItem[] {
  return items.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

export function App() {
  const serverUrl = useMemo(() => resolveServerUrl(), []);
  const [token, setToken] = useState(readStoredToken);
  const [tokenDraft, setTokenDraft] = useState(token);
  const [showToken, setShowToken] = useState(false);

  const api = useMemo(() => new KeroApi({ serverUrl, token }), [serverUrl, token]);

  const [items, setItems] = useState<ChatItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [pulseEnabled, setPulseEnabled] = useState(false);
  const [pulseBusy, setPulseBusy] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seenIdsRef = useRef<Set<string>>(new Set());
  const cursorTsRef = useRef<number | undefined>(undefined);
  const hasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const statusRef = useRef<ConnStatus>(status);
  statusRef.current = status;

  const listRef = useRef<HTMLDivElement | null>(null);
  const stickBottomRef = useRef(true);
  const pendingScrollRestoreRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);

  const appendItem = useCallback((item: ChatItem) => {
    if (seenIdsRef.current.has(item.id)) return;
    seenIdsRef.current.add(item.id);
    setItems((prev) => sortItems([...prev, item]));
  }, []);

  const fetchHistoryPage = useCallback(
    async (until?: number): Promise<{ items: ChatItem[]; nextCursorTs?: number; hasMore: boolean }> => {
      let currentUntil = until;

      for (let hop = 0; hop < MAX_EMPTY_HOPS; hop++) {
        const [users, agents, pulses] = await Promise.all([
          api.fetchEvents('user.said', PAGE_SIZE, currentUntil),
          api.fetchEvents('agent.replied', PAGE_SIZE, currentUntil),
          api.fetchEvents('pulse.ran', PAGE_SIZE, currentUntil),
        ]);

        const rawEvents = [...users, ...agents, ...pulses];
        const anyFull =
          users.length >= PAGE_SIZE || agents.length >= PAGE_SIZE || pulses.length >= PAGE_SIZE;

        const uniqueMap = new Map<string, ChatItem>();
        for (const event of rawEvents) {
          if (uniqueMap.has(event.id) || seenIdsRef.current.has(event.id)) continue;
          const item = toChatItem(event);
          if (item) uniqueMap.set(event.id, item);
        }

        const descItems = Array.from(uniqueMap.values()).sort(
          (a, b) => b.ts - a.ts || b.id.localeCompare(a.id),
        );

        if (descItems.length > 0) {
          const picked = descItems.slice(0, PAGE_SIZE);
          const oldestPicked = picked[picked.length - 1]!;
          return {
            items: picked.reverse(),
            nextCursorTs: oldestPicked.ts,
            hasMore: descItems.length > PAGE_SIZE || anyFull,
          };
        }

        if (!anyFull || rawEvents.length === 0) {
          return { items: [], hasMore: false };
        }

        const minRawTs = Math.min(...rawEvents.map((e) => e.ts));
        if (currentUntil !== undefined && minRawTs >= currentUntil) {
          return { items: [], hasMore: false };
        }
        currentUntil = minRawTs;
      }

      return { items: [], nextCursorTs: currentUntil, hasMore: true };
    },
    [api],
  );

  const loadInitial = useCallback(async () => {
    seenIdsRef.current = new Set();
    cursorTsRef.current = undefined;
    hasMoreRef.current = false;
    loadingMoreRef.current = false;
    stickBottomRef.current = true;
    pendingScrollRestoreRef.current = null;
    setItems([]);
    setHasMore(false);
    setLoadingMore(false);

    const [page, enabled] = await Promise.all([fetchHistoryPage(), api.getPulse()]);

    for (const item of page.items) {
      seenIdsRef.current.add(item.id);
    }
    cursorTsRef.current = page.nextCursorTs;
    hasMoreRef.current = page.hasMore;

    setItems((prev) => {
      const merged = new Map<string, ChatItem>();
      for (const item of [...page.items, ...prev]) {
        merged.set(item.id, item);
      }
      return sortItems(Array.from(merged.values()));
    });
    setHasMore(page.hasMore);
    setPulseEnabled(enabled);
  }, [api, fetchHistoryPage]);

  const loadOlder = useCallback(async () => {
    if (loadingMoreRef.current || !hasMoreRef.current || cursorTsRef.current === undefined) {
      return;
    }

    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchHistoryPage(cursorTsRef.current);
      if (page.items.length > 0) {
        const el = listRef.current;
        if (el) {
          pendingScrollRestoreRef.current = {
            prevHeight: el.scrollHeight,
            prevTop: el.scrollTop,
          };
        }
        for (const item of page.items) {
          seenIdsRef.current.add(item.id);
        }
        setItems((prev) => sortItems([...page.items, ...prev]));
      }
      if (page.nextCursorTs !== undefined) {
        cursorTsRef.current = page.nextCursorTs;
      }
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus('auth');
        setShowToken(true);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [fetchHistoryPage]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let attempt = 0;
    const controller = new AbortController();

    setStatus('connecting');
    setError(null);

    const handleAuthError = () => {
      setStatus('auth');
      setShowToken(true);
      setError('需要有效的 Token');
    };

    loadInitial().catch((err: unknown) => {
      if (!active) return;
      if (err instanceof ApiError && err.status === 401) {
        handleAuthError();
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    });

    const connect = async () => {
      while (active) {
        try {
          await api.consumeStream(
            controller.signal,
            () => {
              if (!active) return;
              attempt = 0;
              setStatus('online');
              setError(null);
            },
            (msg) => {
              if (!active) return;
              const role: Role = msg.type === 'pulse.ran' ? 'pulse' : 'assistant';
              appendItem({ id: msg.id, ts: msg.ts, role, text: msg.text });
            },
          );
        } catch (err: unknown) {
          if (!active || controller.signal.aborted) return;
          if (err instanceof ApiError && err.status === 401) {
            handleAuthError();
            return;
          }
          setStatus('offline');
        }

        if (!active) return;
        const delay = Math.min(1000 * 2 ** attempt, 10_000);
        attempt += 1;
        await new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, delay);
        });
        if (active) setStatus('connecting');
      }
    };

    void connect();

    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, appendItem, loadInitial]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const restore = pendingScrollRestoreRef.current;
    if (restore) {
      el.scrollTop = el.scrollHeight - restore.prevHeight + restore.prevTop;
      pendingScrollRestoreRef.current = null;
      return;
    }
    if (stickBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (el.scrollTop < 60 && hasMoreRef.current && !loadingMoreRef.current) {
      void loadOlder();
    }
  };

  const handleTogglePulse = async () => {
    if (pulseBusy) return;
    setPulseBusy(true);
    setError(null);
    try {
      const enabled = await api.setPulse(!pulseEnabled);
      setPulseEnabled(enabled);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus('auth');
        setShowToken(true);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPulseBusy(false);
    }
  };

  const handleSaveToken = (e: FormEvent) => {
    e.preventDefault();
    const next = tokenDraft.trim();
    writeStoredToken(next);
    setToken(next);
    setShowToken(false);
    setError(null);
  };

  const submitChat = async () => {
    const text = input.trim();
    if (!text || sending) return;

    const tempId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    stickBottomRef.current = true;
    setInput('');
    setSending(true);
    setError(null);
    appendItem({ id: tempId, ts: now, role: 'user', text });

    try {
      const reply = await api.sendChat(text);
      if (statusRef.current !== 'online') {
        appendItem({
          id: `reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ts: Date.now(),
          role: 'assistant',
          text: reply,
        });
      }
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus('auth');
        setShowToken(true);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitChat();
    }
  };

  const dotClass =
    status === 'online'
      ? 'bg-emerald-500'
      : status === 'connecting'
        ? 'bg-amber-500'
        : 'bg-rose-500';

  return (
    <div className="flex h-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${dotClass}`} />
          <span className="text-sm font-medium tracking-tight">Kero</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pulseBusy}
            onClick={() => void handleTogglePulse()}
            className={`rounded-md border px-2.5 py-1 text-xs transition ${
              pulseEnabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900'
            } disabled:opacity-50`}
          >
            Pulse {pulseEnabled ? '开' : '关'}
          </button>

          <button
            type="button"
            onClick={() => {
              setTokenDraft(token);
              setShowToken((v) => !v);
            }}
            className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900"
          >
            Token
          </button>
        </div>
      </header>

      {showToken && (
        <form
          onSubmit={handleSaveToken}
          className="flex shrink-0 items-center gap-2 border-b border-zinc-200 bg-zinc-100/70 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900/60"
        >
          <input
            type="password"
            value={tokenDraft}
            onChange={(e) => setTokenDraft(e.target.value)}
            placeholder="KERO_TOKEN"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950"
          />
          <button
            type="submit"
            className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            保存
          </button>
        </form>
      )}

      {error && (
        <div className="shrink-0 border-b border-rose-500/20 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <main
        ref={listRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-4"
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          {hasMore && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadOlder()}
                className="rounded-md px-2.5 py-1 text-xs text-zinc-500 transition hover:bg-zinc-200/60 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800/60"
              >
                {loadingMore ? '加载中...' : '加载更早'}
              </button>
            </div>
          )}
          {items.map((item) => {
            const isUser = item.role === 'user';
            return (
              <div
                key={item.id}
                className={`flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div className="flex items-center gap-1.5 px-1 text-[11px] text-zinc-400">
                  {item.role === 'pulse' && (
                    <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      Pulse
                    </span>
                  )}
                  <span>{formatTime(item.ts)}</span>
                </div>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                    isUser
                      ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900'
                      : item.role === 'pulse'
                        ? 'border border-amber-500/25 bg-amber-500/5 text-zinc-900 dark:text-zinc-100'
                        : 'border border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  {item.text}
                </div>
              </div>
            );
          })}
        </div>
      </main>

      <footer className="shrink-0 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="mx-auto flex max-w-2xl items-end gap-2">
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={sending}
            placeholder="消息"
            className="max-h-36 min-h-9 flex-1 resize-none rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button
            type="button"
            disabled={sending || !input.trim()}
            onClick={() => void submitChat()}
            className="h-9 shrink-0 rounded-xl bg-zinc-900 px-4 text-sm text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            发送
          </button>
        </div>
      </footer>
    </div>
  );
}
