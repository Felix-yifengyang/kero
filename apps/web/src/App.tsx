import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ChatMessageItem, KeroApi, type PendingApproval } from '@kero/client';
import { DebugDrawer, type DebugTab } from './DebugDrawer.tsx';

const resolveServerUrl = () =>
  (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');

type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';

const TOKEN_KEY = 'kero_token';
const PAGE_SIZE = 6;
const sortItems = (xs: ChatMessageItem[]) => [...xs].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

export function App() {
  const serverUrl = useMemo(resolveServerUrl, []);
  const [token, setToken] = useState(() => { try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; } });
  const [tokenDraft, setTokenDraft] = useState(token);
  const [showToken, setShowToken] = useState(false);
  const [panel, setPanel] = useState<DebugTab | null>(null);
  const api = useMemo(() => new KeroApi({ serverUrl, token }), [serverUrl, token]);

  const [items, setItems] = useState<ChatMessageItem[]>([]);
  const [streaming, setStreaming] = useState<{ id: string; text: string; tool?: string } | null>(null);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null);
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

  const mergeItems = useCallback((incoming: readonly ChatMessageItem[]) => {
    for (const item of incoming) seenIds.current.add(item.id);
    setItems((prev) => sortItems(Array.from(new Map([...incoming, ...prev].map((i) => [i.id, i])).values())));
  }, []);

  const loadOlder = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current || cursorTs.current === undefined) return;
    loadingRef.current = true;
    setLoadingMore(true);
    try {
      const page = await api.fetchMessages(PAGE_SIZE, cursorTs.current);
      if (page.messages.length && listRef.current) restoreScroll.current = { h: listRef.current.scrollHeight, top: listRef.current.scrollTop };
      if (page.messages.length) mergeItems(page.messages);
      if (page.nextCursor !== undefined) cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
    } catch (err) {
      fail(err);
    } finally {
      loadingRef.current = false;
      setLoadingMore(false);
    }
  }, [api, fail, mergeItems]);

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

    Promise.all([api.fetchMessages(PAGE_SIZE), api.getPulse(), api.fetchApprovals()]).then(([page, enabled, pending]) => {
      if (!active) return;
      cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
      setPulseEnabled(enabled);
      setApprovals([...pending]);
      mergeItems(page.messages);
    }).catch((err) => { if (active) fail(err); });

    (async () => {
      while (active) {
        try {
          await api.consumeStream(ctrl.signal, {
            onOpen: () => { if (active) { attempt = 0; setStatus('online'); setError(null); } },
            onMessage: (m) => {
              if (!active) return;
              if (m.role !== 'user') setStreaming(null);
              if (!seenIds.current.has(m.id)) mergeItems([m]);
            },
            onApproval: (ev) => {
              if (!active) return;
              if (ev.state === 'requested') {
                setApprovals((prev) => (prev.some((x) => x.id === ev.item.id) ? prev : [...prev, ev.item]));
              } else {
                setApprovals((prev) => prev.filter((x) => x.id !== ev.id));
              }
            },
            onDelta: (ev) => {
              if (!active) return;
              setStreaming((prev) => {
                const same = prev && prev.id === ev.streamId;
                const curText = same ? prev.text : '';
                if (!curText && !ev.delta.trim()) return same ? prev : null;
                return same ? { ...prev, text: curText + ev.delta } : { id: ev.streamId, text: ev.delta.trimStart() };
              });
            },
            onToolStatus: (ev) => {
              if (!active) return;
              setStreaming((prev) => {
                const base = prev && prev.id === ev.streamId ? prev : { id: ev.streamId, text: '' };
                const cleanText = base.text.trim() ? base.text : '';
                if (ev.status === 'start') return { ...base, text: cleanText, tool: ev.name };
                const { tool: _, ...rest } = base;
                return { ...rest, text: cleanText };
              });
            },
          });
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
  }, [api, fail, mergeItems]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (restoreScroll.current) { el.scrollTop = el.scrollHeight - restoreScroll.current.h + restoreScroll.current.top; restoreScroll.current = null; return; }
    if (stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [items, streaming]);

  const handleApproval = async (id: string, allow: boolean) => {
    setApprovalBusy(id);
    setError(null);
    try {
      await api.resolveApproval(id, allow);
      setApprovals((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      fail(err);
    } finally {
      setApprovalBusy(null);
    }
  };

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
    } catch (err) {
      setStreaming(null);
      fail(err);
    } finally { setSending(false); }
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
        <div className="flex items-center gap-1.5">
          {([['health', '状态'], ['tasks', '任务'], ['files', '文件']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPanel((p) => (p === id ? null : id))}
              className={`rounded-md border px-2 py-1 text-xs transition ${
                panel === id
                  ? 'border-zinc-400 bg-zinc-200/70 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100'
                  : 'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900'
              }`}
            >
              {label}
            </button>
          ))}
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
      {panel && <DebugDrawer api={api} tab={panel} onClose={() => setPanel(null)} onError={fail} />}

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
          {streaming && (streaming.text.trim() || streaming.tool) && (
            <div className="flex flex-col items-start gap-1">
              {streaming.tool && <div className="px-1 text-[11px] text-zinc-400">调用 {streaming.tool}...</div>}
              {streaming.text.trim() && (
                <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl border border-zinc-200 bg-white px-3.5 py-2 text-sm leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100">
                  {streaming.text.trimStart()}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {approvals.length > 0 && (
        <div className="shrink-0 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2">
          <div className="mx-auto flex max-w-2xl flex-col gap-2">
            {approvals.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-amber-800 dark:text-amber-200">{a.tool}</span>
                  <span className="ml-1.5 text-zinc-600 dark:text-zinc-400">{JSON.stringify(a.args)}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button type="button" disabled={approvalBusy === a.id} onClick={() => void handleApproval(a.id, true)} className="rounded-md bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500 disabled:opacity-50">允许</button>
                  <button type="button" disabled={approvalBusy === a.id} onClick={() => void handleApproval(a.id, false)} className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">拒绝</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <footer className="shrink-0 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="mx-auto flex max-w-2xl items-end gap-2">
          <textarea rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} disabled={sending} placeholder="消息" className="max-h-36 min-h-9 flex-1 resize-none rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900" />
          <button type="button" disabled={sending || !input.trim()} onClick={() => void submitChat()} className="h-9 shrink-0 rounded-xl bg-zinc-900 px-4 text-sm text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200">发送</button>
        </div>
      </footer>
    </div>
  );
}
