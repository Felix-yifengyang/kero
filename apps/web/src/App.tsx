import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, KeroApi, type KeroEvent, resolveServerUrl } from './api.ts';

type Role = 'user' | 'assistant' | 'pulse';
type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';
interface ChatItem { readonly id: string; readonly ts: number; readonly role: Role; readonly text: string }

const TOKEN_KEY = 'kero_token';
const PAGE_SIZE = 6;
const sortItems = (xs: ChatItem[]) => [...xs].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function toChatItem(e: KeroEvent): ChatItem | undefined {
  if (typeof e.data !== 'object' || e.data === null) return undefined;
  const { text, spoke } = e.data as Record<string, unknown>;
  if (typeof text !== 'string' || (e.type === 'pulse.ran' && spoke !== true)) return undefined;
  const role: Role | undefined = e.type === 'user.said' ? 'user' : e.type === 'agent.replied' ? 'assistant' : e.type === 'pulse.ran' ? 'pulse' : undefined;
  return role ? { id: e.id, ts: e.ts, role, text } : undefined;
}

export function App() {
  const serverUrl = useMemo(resolveServerUrl, []);
  const [token, setToken] = useState(() => { try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; } });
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

  const seenIds = useRef(new Set<string>());
  const cursorTs = useRef<number | undefined>(undefined);
  const hasMoreRef = useRef(false);
  const loadingRef = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  const listRef = useRef<HTMLDivElement | null>(null);
  const stickBottom = useRef(true);
  const restoreScroll = useRef<{ h: number; top: number } | null>(null);

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) { setStatus('auth'); setShowToken(true); setError('需要有效的 Token'); return; }
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const mergeItems = useCallback((incoming: readonly ChatItem[]) => {
    for (const item of incoming) seenIds.current.add(item.id);
    setItems((prev) => sortItems(Array.from(new Map([...incoming, ...prev].map((i) => [i.id, i])).values())));
  }, []);

  const fetchPage = useCallback(async (until?: number) => {
    let cur = until;
    for (let hop = 0; hop < 5; hop++) {
      const [u, a, p] = await Promise.all([
        api.fetchEvents('user.said', PAGE_SIZE, cur),
        api.fetchEvents('agent.replied', PAGE_SIZE, cur),
        api.fetchEvents('pulse.ran', PAGE_SIZE, cur),
      ]);
      const raw = [...u, ...a, ...p];
      const anyFull = u.length >= PAGE_SIZE || a.length >= PAGE_SIZE || p.length >= PAGE_SIZE;
      const desc = Array.from(new Map(raw.flatMap((e) => {
        if (seenIds.current.has(e.id)) return [];
        const item = toChatItem(e);
        return item ? [[item.id, item] as const] : [];
      })).values()).sort((x, y) => y.ts - x.ts || y.id.localeCompare(x.id));

      if (desc.length) {
        const picked = desc.slice(0, PAGE_SIZE);
        return { items: picked.reverse(), nextCursor: picked[picked.length - 1]!.ts, hasMore: desc.length > PAGE_SIZE || anyFull };
      }
      if (!anyFull || !raw.length) return { items: [], hasMore: false };
      const minTs = Math.min(...raw.map((e) => e.ts));
      if (cur !== undefined && minTs >= cur) return { items: [], hasMore: false };
      cur = minTs;
    }
    return { items: [], nextCursor: cur, hasMore: true };
  }, [api]);

  const loadOlder = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current || cursorTs.current === undefined) return;
    loadingRef.current = true;
    setLoadingMore(true);
    try {
      const page = await fetchPage(cursorTs.current);
      if (page.items.length && listRef.current) restoreScroll.current = { h: listRef.current.scrollHeight, top: listRef.current.scrollTop };
      if (page.items.length) mergeItems(page.items);
      if (page.nextCursor !== undefined) cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
    } catch (err) {
      fail(err);
    } finally {
      loadingRef.current = false;
      setLoadingMore(false);
    }
  }, [fail, fetchPage, mergeItems]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let attempt = 0;
    const ctrl = new AbortController();
    seenIds.current = new Set();
    cursorTs.current = undefined;
    hasMoreRef.current = false;
    loadingRef.current = false;
    stickBottom.current = true;
    restoreScroll.current = null;
    setItems([]);
    setHasMore(false);
    setStatus('connecting');
    setError(null);

    Promise.all([fetchPage(), api.getPulse()]).then(([page, enabled]) => {
      if (!active) return;
      cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
      setPulseEnabled(enabled);
      mergeItems(page.items);
    }).catch((err) => { if (active) fail(err); });

    (async () => {
      while (active) {
        try {
          await api.consumeStream(
            ctrl.signal,
            () => { if (active) { attempt = 0; setStatus('online'); setError(null); } },
            (m) => { if (active && !seenIds.current.has(m.id)) mergeItems([{ id: m.id, ts: m.ts, role: m.type === 'pulse.ran' ? 'pulse' : 'assistant', text: m.text }]); },
          );
        } catch (err) {
          if (!active || ctrl.signal.aborted) return;
          if (err instanceof ApiError && err.status === 401) { fail(err); return; }
          setStatus('offline');
        }
        if (!active) return;
        await new Promise<void>((r) => { timer = window.setTimeout(r, Math.min(1000 * 2 ** attempt++, 10_000)); });
        if (active) setStatus('connecting');
      }
    })();

    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); ctrl.abort(); };
  }, [api, fail, fetchPage, mergeItems]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (restoreScroll.current) { el.scrollTop = el.scrollHeight - restoreScroll.current.h + restoreScroll.current.top; restoreScroll.current = null; return; }
    if (stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  const handleTogglePulse = async () => {
    if (pulseBusy) return;
    setPulseBusy(true);
    setError(null);
    try { setPulseEnabled(await api.setPulse(!pulseEnabled)); } catch (err) { fail(err); } finally { setPulseBusy(false); }
  };

  const handleSaveToken = (e: FormEvent) => {
    e.preventDefault();
    const next = tokenDraft.trim();
    try { if (next) localStorage.setItem(TOKEN_KEY, next); else localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
    setToken(next);
    setShowToken(false);
    setError(null);
  };

  const submitChat = async () => {
    const text = input.trim();
    if (!text || sending) return;
    stickBottom.current = true;
    setInput('');
    setSending(true);
    setError(null);
    mergeItems([{ id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), role: 'user', text }]);
    try {
      const reply = await api.sendChat(text);
      if (statusRef.current !== 'online') mergeItems([{ id: `reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), role: 'assistant', text: reply }]);
    } catch (err) { fail(err); } finally { setSending(false); }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submitChat(); }
  };

  const dot = status === 'online' ? 'bg-emerald-500' : status === 'connecting' ? 'bg-amber-500' : 'bg-rose-500';
  return (
    <div className="flex h-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${dot}`} />
          <span className="text-sm font-medium tracking-tight">Kero</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" disabled={pulseBusy} onClick={() => void handleTogglePulse()} className={`rounded-md border px-2.5 py-1 text-xs transition disabled:opacity-50 ${pulseEnabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}>
            Pulse {pulseEnabled ? '开' : '关'}
          </button>
          <button type="button" onClick={() => { setTokenDraft(token); setShowToken((v) => !v); }} className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900">
            Token
          </button>
        </div>
      </header>

      {showToken && (
        <form onSubmit={handleSaveToken} className="flex shrink-0 items-center gap-2 border-b border-zinc-200 bg-zinc-100/70 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
          <input type="password" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder="KERO_TOKEN" autoComplete="off" className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950" />
          <button type="submit" className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200">保存</button>
        </form>
      )}
      {error && <div className="shrink-0 border-b border-rose-500/20 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-700 dark:text-rose-300">{error}</div>}

      <main ref={listRef} onScroll={(e) => { const el = e.currentTarget; stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; if (el.scrollTop < 60 && hasMoreRef.current && !loadingRef.current) void loadOlder(); }} className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-2xl flex-col gap-3">
          {hasMore && (
            <div className="flex justify-center pb-1">
              <button type="button" disabled={loadingMore} onClick={() => void loadOlder()} className="rounded-md px-2.5 py-1 text-xs text-zinc-500 transition hover:bg-zinc-200/60 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800/60">
                {loadingMore ? '加载中...' : '加载更早'}
              </button>
            </div>
          )}
          {items.map((item) => (
            <div key={item.id} className={`flex flex-col gap-1 ${item.role === 'user' ? 'items-end' : 'items-start'}`}>
              <div className="flex items-center gap-1.5 px-1 text-[11px] text-zinc-400">
                {item.role === 'pulse' && <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">Pulse</span>}
                <span>{fmtTime(item.ts)}</span>
              </div>
              <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${item.role === 'user' ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900' : item.role === 'pulse' ? 'border border-amber-500/25 bg-amber-500/5 text-zinc-900 dark:text-zinc-100' : 'border border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100'}`}>
                {item.text}
              </div>
            </div>
          ))}
        </div>
      </main>

      <footer className="shrink-0 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="mx-auto flex max-w-2xl items-end gap-2">
          <textarea rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} disabled={sending} placeholder="消息" className="max-h-36 min-h-9 flex-1 resize-none rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900" />
          <button type="button" disabled={sending || !input.trim()} onClick={() => void submitChat()} className="h-9 shrink-0 rounded-xl bg-zinc-900 px-4 text-sm text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200">发送</button>
        </div>
      </footer>
    </div>
  );
}
