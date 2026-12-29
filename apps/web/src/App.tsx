import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ChatMessageItem, type ClientSettings, DEFAULT_SERVER_URL as FALLBACK_URL, formatTime, KeroApi, loadClientSettings, mergeMessages, type PendingApproval, saveClientSettings } from '@kero/client';
import { DebugDrawer, type DebugTab } from './DebugDrawer.tsx';
import { createInfoApi, isInfoBriefing, type InfoBriefingItem } from './info/api.ts';
import { InfoView } from './info/InfoView.tsx';

const DEFAULT_SERVER_URL = (import.meta.env.VITE_KERO_SERVER_URL?.trim() || FALLBACK_URL).replace(/\/$/, '');

type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';
type ViewTab = 'chat' | 'info';

const PAGE_SIZE = 6;
const sortBriefings = (xs: readonly InfoBriefingItem[]) => [...new Map(xs.map((b) => [b.id, b])).values()].sort((a, b) => b.generatedAt - a.generatedAt);

export function App() {
  const [settings, setSettings] = useState<ClientSettings>(() => loadClientSettings(DEFAULT_SERVER_URL));
  const [view, setView] = useState<ViewTab>('chat');
  const [panel, setPanel] = useState<DebugTab | null>(null);
  const api = useMemo(() => new KeroApi({ serverUrl: settings.serverUrl, token: settings.token }), [settings]);
  const infoApi = useMemo(() => createInfoApi(api), [api]);

  const [items, setItems] = useState<ChatMessageItem[]>([]);
  const [briefings, setBriefings] = useState<readonly InfoBriefingItem[]>([]);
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
    if (err instanceof ApiError && err.status === 401) { setStatus('auth'); setPanel('general'); setError('需要 Token'); return; }
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  const mergeItems = useCallback((incoming: readonly ChatMessageItem[]) => {
    for (const item of incoming) seenIds.current.add(item.id);
    setItems((prev) => mergeMessages(prev, incoming));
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

    Promise.all([api.fetchMessages(PAGE_SIZE), api.getPulse(), api.fetchApprovals(), infoApi.fetchBriefings(20).catch(() => [])]).then(([page, enabled, pending, bs]) => {
      if (!active) return;
      cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
      setPulseEnabled(enabled);
      setApprovals([...pending]);
      setBriefings(sortBriefings(bs));
      mergeItems(page.messages);
    }).catch((err) => { if (active) fail(err); });

    void api.streamWithRetry(
      ctrl.signal,
      {
        onOpen: () => { if (active) { setStatus('online'); setError(null); } },
        onMessage: (m) => {
          if (!active) return;
          if (m.role !== 'user') setStreaming(null);
          if (!seenIds.current.has(m.id)) mergeItems([m]);
        },
        onApproval: (ev) => {
          if (!active) return;
          setApprovals((prev) => (ev.state === 'requested'
            ? (prev.some((x) => x.id === ev.item.id) ? prev : [...prev, ev.item])
            : prev.filter((x) => x.id !== ev.id)));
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
        onEvent: (name, data) => {
          if (!active) return;
          if (name === 'pulse' && typeof data === 'object' && data !== null) {
            const enabled = (data as { enabled?: unknown }).enabled;
            if (typeof enabled === 'boolean') setPulseEnabled(enabled);
          } else if (name === 'briefing' && isInfoBriefing(data)) {
            setBriefings((prev) => sortBriefings([data, ...prev]));
          }
        },
      },
      {
        onError: (err) => {
          if (err instanceof ApiError && err.status === 401) { fail(err); return 'stop'; }
          setStatus('offline');
        },
        onReconnect: () => setStatus('connecting'),
      },
    );

    return () => { active = false; ctrl.abort(); };
  }, [api, infoApi, fail, mergeItems]);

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

  const handleSaveSettings = (next: ClientSettings) => {
    const saved = saveClientSettings({ serverUrl: next.serverUrl || DEFAULT_SERVER_URL, token: next.token });
    setSettings({ serverUrl: saved.serverUrl || DEFAULT_SERVER_URL, token: saved.token });
    setError(null);
  };

  const submitChat = async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || sending) return;
    stickBottom.current = true;
    if (override === undefined) setInput('');
    setSending(true);
    setError(null);
    mergeItems([{ id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), role: 'user', text }]);
    try {
      const reply = await api.sendChat(text, 'web');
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
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${dot}`} />
            <span className="text-sm font-medium tracking-tight">Kero</span>
          </div>
          <nav className="flex gap-1">
            {([['chat', '对话'], ['info', '情报']] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={`rounded-md px-2.5 py-1 text-xs transition ${view === id ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-zinc-500 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
        <button
          type="button"
          onClick={() => setPanel((p) => (p ? null : 'general'))}
          className={`rounded-md border px-2.5 py-1 text-xs transition ${panel ? 'border-zinc-400 bg-zinc-200/70 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100' : 'border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900'}`}
        >
          设置
        </button>
      </header>

      {error && <div className="shrink-0 border-b border-rose-500/20 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-700 dark:text-rose-300">{error}</div>}
      {panel && (
        <DebugDrawer
          api={api}
          tab={panel}
          onTabChange={setPanel}
          settings={settings}
          defaultServerUrl={DEFAULT_SERVER_URL}
          pulseEnabled={pulseEnabled}
          pulseBusy={pulseBusy}
          onSaveSettings={handleSaveSettings}
          onTogglePulse={() => void handleTogglePulse()}
          onClose={() => setPanel(null)}
          onError={fail}
        />
      )}

      {view === 'info' ? (
        <InfoView
          infoApi={infoApi}
          briefings={briefings}
          onBriefingAdded={(b) => setBriefings((prev) => sortBriefings([b, ...prev]))}
          onAsk={(prompt) => { setView('chat'); void submitChat(prompt); }}
          onError={fail}
        />
      ) : (
      <>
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
                <span>{formatTime(item.ts)}</span>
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
      </>
      )}
    </div>
  );
}
