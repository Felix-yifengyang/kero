import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ChatMessageItem, type ClientSettings, DEFAULT_SERVER_URL as FALLBACK_URL, formatTime, KeroApi, loadClientSettings, mergeMessages, type PendingApproval, saveClientSettings } from '@kero/client';
import { DebugDrawer, type DebugTab } from './DebugDrawer.tsx';
import { createInfoApi, isInfoBriefing } from './info/api.ts';
import { InfoView } from './info/InfoView.tsx';

const DEFAULT_SERVER_URL = (import.meta.env.VITE_KERO_SERVER_URL?.trim() || FALLBACK_URL).replace(/\/$/, '');

type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';
type ViewTab = 'chat' | 'info';

const PAGE_SIZE = 6;

export function App() {
  const [settings, setSettings] = useState<ClientSettings>(() => loadClientSettings(DEFAULT_SERVER_URL));
  const [view, setView] = useState<ViewTab>('chat');
  const [panel, setPanel] = useState<DebugTab | null>(null);
  const api = useMemo(() => new KeroApi({ serverUrl: settings.serverUrl, token: settings.token }), [settings]);
  const infoApi = useMemo(() => createInfoApi(api), [api]);

  const [items, setItems] = useState<ChatMessageItem[]>([]);
  const [infoRefreshTick, setInfoRefreshTick] = useState(0);
  const [infoRunning, setInfoRunning] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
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

    Promise.all([api.fetchMessages(PAGE_SIZE), api.getPulse(), api.fetchApprovals()]).then(([page, enabled, pending]) => {
      if (!active) return;
      cursorTs.current = page.nextCursor;
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
      setPulseEnabled(enabled);
      setApprovals([...pending]);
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
            setInfoRefreshTick((n) => n + 1);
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

  useEffect(() => {
    if (!infoNotice) return;
    const t = setTimeout(() => setInfoNotice(null), 3500);
    return () => clearTimeout(t);
  }, [infoNotice]);

  const handleInfoRun = async () => {
    if (infoRunning) return;
    setInfoRunning(true);
    setInfoNotice(null);
    try {
      const res = await infoApi.run();
      if (res.briefing) setInfoRefreshTick((n) => n + 1);
      setInfoNotice(res.briefing ? `+${res.briefing.entries.length}` : '无新增');
    } catch (err) {
      fail(err);
    } finally {
      setInfoRunning(false);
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
    <div className="flex h-full flex-col bg-canvas text-ink">
      <header className="k-header shrink-0 px-4 py-2.5 sm:px-6">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${dot}`} />
              <span className="text-sm font-semibold tracking-tight">Kero</span>
            </div>
            <nav className="flex gap-1 rounded-pill bg-muted-bg p-0.5">
              {([['info', '情报'], ['chat', '对话']] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  className={`k-pill py-1 ${view === id ? 'k-pill-active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>
          <div className="flex items-center gap-2">
            {view === 'info' && (
              <>
                {infoNotice && <span className="text-xs text-ink-muted">{infoNotice}</span>}
                <button
                  type="button"
                  disabled={infoRunning}
                  title="拉取新情报"
                  aria-label="拉取新情报"
                  onClick={() => void handleInfoRun()}
                  className="k-btn border-transparent px-2 text-ink-secondary hover:text-ink"
                >
                  <svg viewBox="0 0 24 24" className={`h-4 w-4 ${infoRunning ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M20 11a8 8 0 1 0 2.3 5.7M20 4v7h-7" />
                  </svg>
                </button>
              </>
            )}
            <button type="button" onClick={() => setPanel((p) => (p ? null : 'general'))} className="k-btn">
              设置
            </button>
          </div>
        </div>
      </header>

      {error && (
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-1.5 text-xs sm:px-6" style={{ background: 'var(--k-err-soft)', color: 'var(--k-err)' }}>
          <span className="truncate">{error}</span>
          <button type="button" onClick={() => setError(null)} className="shrink-0 opacity-75 hover:opacity-100">×</button>
        </div>
      )}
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
          refreshTick={infoRefreshTick}
          onAsk={(prompt) => { setView('chat'); void submitChat(prompt); }}
          onError={fail}
        />
      ) : (
      <>
      <main ref={listRef} onScroll={(e) => { const el = e.currentTarget; stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; if (el.scrollTop < 60 && hasMoreRef.current && !loadingRef.current) void loadOlder(); }} className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {hasMore && (
            <div className="flex justify-center pb-1">
              <button type="button" disabled={loadingMore} onClick={() => void loadOlder()} className="k-pill">
                {loadingMore ? '加载中...' : '加载更早'}
              </button>
            </div>
          )}
          {items.map((item) => (
            <div key={item.id} className={`flex flex-col gap-1 ${item.role === 'user' ? 'items-end' : 'items-start'}`}>
              <div className="flex items-center gap-1.5 px-1 text-[11px] text-ink-muted">
                {item.role === 'pulse' && <span className="k-chip py-0 text-[10px] text-amber-600 dark:text-amber-400">Pulse</span>}
                <span>{formatTime(item.ts)}</span>
              </div>
              <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-card px-3.5 py-2.5 text-sm leading-relaxed ${item.role === 'user' ? 'bg-ink text-surface' : item.role === 'pulse' ? 'border border-amber-500/25 bg-amber-500/5 text-ink' : 'k-card hover:transform-none text-ink'}`}>
                {item.text}
              </div>
            </div>
          ))}
          {streaming && (streaming.text.trim() || streaming.tool) && (
            <div className="flex flex-col items-start gap-1">
              {streaming.tool && <div className="px-1 text-[11px] text-ink-muted">调用 {streaming.tool}...</div>}
              {streaming.text.trim() && (
                <div className="k-card max-w-[85%] whitespace-pre-wrap break-words px-3.5 py-2.5 text-sm leading-relaxed text-ink">
                  {streaming.text.trimStart()}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {approvals.length > 0 && (
        <div className="shrink-0 border-t border-amber-500/30 bg-amber-500/10 px-4 py-2">
          <div className="mx-auto flex max-w-3xl flex-col gap-2">
            {approvals.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-amber-800 dark:text-amber-200">{a.tool}</span>
                  <span className="ml-1.5 text-ink-secondary">{JSON.stringify(a.args)}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button type="button" disabled={approvalBusy === a.id} onClick={() => void handleApproval(a.id, true)} className="k-btn border-transparent bg-emerald-600 text-white hover:bg-emerald-500">允许</button>
                  <button type="button" disabled={approvalBusy === a.id} onClick={() => void handleApproval(a.id, false)} className="k-btn">拒绝</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <footer className="k-header shrink-0 border-b-0 border-t border-line px-4 py-3">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} disabled={sending} placeholder="消息" className="k-input max-h-36 min-h-9 flex-1 resize-none py-2 text-sm disabled:opacity-60" />
          <button type="button" disabled={sending || !input.trim()} onClick={() => void submitChat()} className="k-btn k-btn-primary h-9 shrink-0 px-4 text-sm">发送</button>
        </div>
      </footer>
      </>
      )}
    </div>
  );
}
