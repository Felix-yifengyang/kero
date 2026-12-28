import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ChatMessageItem, type ClientSettings, KeroApi, loadClientSettings, type PendingApproval, saveClientSettings } from '@kero/client';
import { hideChat, startDrag } from '../lib/desktop.ts';

type ConnStatus = 'connecting' | 'online' | 'offline' | 'auth';
type MailFilter = 'all' | 'incoming' | 'sent';

const PAGE_SIZE = 12;
const DEFAULT_SERVER_URL = (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');
const sortItems = (xs: ChatMessageItem[]) => [...xs].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const dateKey = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const formatDateLabel = (ts: number) => {
  const now = new Date();
  const key = dateKey(ts);
  if (key === dateKey(now.getTime())) return '今天';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (key === dateKey(y.getTime())) return '昨天';
  const d = new Date(ts);
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}-${md}`;
};
const META = {
  user: { label: '我寄出的', card: 'bg-[#e9f7d6]', badge: 'border-[#1f3a2e]/40 bg-[#c7f4cb]', stripe: 'bg-[#5ecb75]' },
  pulse: { label: 'Kero 来信', card: 'bg-[#fdf6e2]', badge: 'border-[#1f3a2e]/40 bg-[#f7d89c]', stripe: 'bg-[#e06c75]' },
  assistant: { label: 'Kero 回信', card: 'bg-[#fffef5]', badge: 'border-[#1f3a2e]/30 bg-[#f4ebd0]', stripe: 'bg-[#1f3a2e]/70' },
} as const;
const EMPTY_TEXT = { sent: '还没有寄出过信', incoming: '还没有收到来信', all: '信箱还是空的' } as const;

/** 像素风往来信箱：按日期整理寄出与来信，支持筛选、审批与写信寄出。 */
export function MailboxView({ onClose }: { onClose?: () => void }) {
  const [settings, setSettings] = useState<ClientSettings>(() => loadClientSettings(DEFAULT_SERVER_URL));
  const [urlDraft, setUrlDraft] = useState(settings.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(settings.token);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const api = useMemo(() => new KeroApi({ serverUrl: settings.serverUrl, token: settings.token }), [settings]);

  const [items, setItems] = useState<ChatMessageItem[]>([]);
  const [filter, setFilter] = useState<MailFilter>('all');
  const [writing, setWriting] = useState<{ id: string; tool?: string } | null>(null);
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
    if (err instanceof ApiError && err.status === 401) { setStatus('auth'); setSettingsOpen(true); setError('需要 Token'); return; }
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setSettingsOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen]);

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
    } catch (err) { fail(err); } finally { loadingRef.current = false; setLoadingMore(false); }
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
    setItems([]); setWriting(null); setHasMore(false); setStatus('connecting'); setError(null);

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
            onMessage: (m) => { if (!active) return; if (m.role !== 'user') setWriting(null); if (!seenIds.current.has(m.id)) mergeItems([m]); },
            onApproval: (ev) => {
              if (!active) return;
              setApprovals((p) => (ev.state === 'requested' ? (p.some((x) => x.id === ev.item.id) ? p : [...p, ev.item]) : p.filter((x) => x.id !== ev.id)));
            },
            onDelta: (ev) => { if (active) setWriting((p) => (p?.id === ev.streamId ? p : { id: ev.streamId })); },
            onToolStatus: (ev) => {
              if (!active) return;
              setWriting((p) => (ev.status === 'start' ? { id: ev.streamId, tool: ev.name } : p?.id === ev.streamId ? { id: ev.streamId } : p));
            },
            onEvent: (name, data) => {
              if (!active || name !== 'pulse' || typeof data !== 'object' || data === null) return;
              const enabled = (data as { enabled?: unknown }).enabled;
              if (typeof enabled === 'boolean') setPulseEnabled(enabled);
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

    return () => { active = false; if (timer) window.clearTimeout(timer); ctrl.abort(); };
  }, [api, fail, mergeItems]);

  const grouped = useMemo(() => {
    const visible = items.filter((i) => (filter === 'incoming' ? i.role !== 'user' : filter === 'sent' ? i.role === 'user' : true));
    const groups: { key: string; label: string; letters: ChatMessageItem[] }[] = [];
    for (const item of visible) {
      const key = dateKey(item.ts);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.letters.push(item);
      else groups.push({ key, label: formatDateLabel(item.ts), letters: [item] });
    }
    return groups;
  }, [items, filter]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (restoreScroll.current) { el.scrollTop = el.scrollHeight - restoreScroll.current.h + restoreScroll.current.top; restoreScroll.current = null; return; }
    if (stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [grouped, writing, sending]);

  const submitLetter = async () => {
    const text = input.trim();
    if (!text || sending) return;
    stickBottom.current = true;
    setInput(''); setSending(true); setError(null);
    mergeItems([{ id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), role: 'user', text }]);
    try {
      const reply = await api.sendChat(text, 'pet');
      if (statusRef.current !== 'online') mergeItems([{ id: `reply-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), role: 'assistant', text: reply }]);
    } catch (err) { setWriting(null); fail(err); } finally { setSending(false); }
  };

  const handleSaveSettings = (e?: FormEvent) => {
    e?.preventDefault();
    const saved = saveClientSettings({ serverUrl: urlDraft || DEFAULT_SERVER_URL, token: tokenDraft });
    setSettings({ serverUrl: saved.serverUrl || DEFAULT_SERVER_URL, token: saved.token });
    setUrlDraft(saved.serverUrl || DEFAULT_SERVER_URL); setTokenDraft(saved.token);
    setSettingsDirty(false); setSettingsSaved(true); setError(null);
  };

  const resolveApproval = async (id: string, allow: boolean) => {
    setApprovalBusy(id);
    try { await api.resolveApproval(id, allow); setApprovals((p) => p.filter((x) => x.id !== id)); }
    catch (e) { fail(e); } finally { setApprovalBusy(null); }
  };

  const togglePulse = async () => {
    setPulseBusy(true);
    try { setPulseEnabled(await api.setPulse(!pulseEnabled)); } catch (e) { fail(e); } finally { setPulseBusy(false); }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submitLetter(); }
  };

  const dot = status === 'online' ? 'bg-[#5ecb75]' : status === 'connecting' ? 'bg-amber-400' : 'bg-[#e06c75]';
  const showWriting = sending || writing !== null;

  return (
    <div className="flex h-full flex-col border-2 border-[#1f3a2e] bg-[#f4ebd0] text-[#1f3a2e]">
      <header
        onPointerDown={(e) => { if (e.button === 0 && (e.target as HTMLElement).closest('button') === null) void startDrag(); }}
        className="flex shrink-0 cursor-grab items-center justify-between border-b-2 border-[#1f3a2e] bg-[#fffef5] px-3 py-2 active:cursor-grabbing"
      >
        <div className="flex items-center gap-1.5">
          <span className={`h-2 w-2 rounded-xs border border-[#1f3a2e] ${dot}`} />
          <span className="text-xs font-bold tracking-wide">Kero 信箱</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setUrlDraft(settings.serverUrl); setTokenDraft(settings.token);
              setSettingsDirty(false); setSettingsSaved(false); setSettingsOpen((v) => !v);
            }}
            className={`cursor-pointer rounded-sm border border-[#1f3a2e] px-2 py-0.5 text-[10px] font-medium ${settingsOpen ? 'bg-[#98ea9c]' : 'bg-[#fffef5] hover:bg-[#f4ebd0]'}`}
          >
            设置
          </button>
          <button type="button" onClick={() => (onClose ? onClose() : void hideChat())} aria-label="关闭" className="cursor-pointer rounded-sm px-1.5 py-0.5 text-xs font-bold leading-none text-[#1f3a2e]/65 hover:bg-[#f4ebd0] hover:text-[#1f3a2e]">×</button>
        </div>
      </header>

      {settingsOpen && (
        <form onSubmit={handleSaveSettings} className="flex shrink-0 flex-col gap-2 border-b-2 border-[#1f3a2e] bg-[#f9f4e4] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">设置</span>
            <div className="flex items-center gap-2">
              {settingsSaved && <span className="text-[11px] text-[#2b6f3e]">已保存</span>}
              <button type="submit" disabled={!settingsDirty} className="cursor-pointer rounded-sm border border-[#1f3a2e] bg-[#98ea9c] px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-40">保存</button>
              <button type="button" onClick={() => setSettingsOpen(false)} className="cursor-pointer px-1.5 py-0.5 text-[11px] text-[#1f3a2e]/65 hover:text-[#1f3a2e]">关闭</button>
            </div>
          </div>
          <div className="flex flex-col gap-1.5 rounded-sm border border-[#1f3a2e]/35 bg-[#fffef5] p-2.5">
            <label className="flex items-center gap-2 text-xs">
              <span className="w-16 shrink-0 text-[#1f3a2e]/65">服务地址</span>
              <input value={urlDraft} onChange={(e) => { setUrlDraft(e.target.value); setSettingsDirty(true); setSettingsSaved(false); }} placeholder={DEFAULT_SERVER_URL} className="min-w-0 flex-1 rounded-sm border border-[#1f3a2e]/50 bg-[#fffef5] px-2 py-0.5 text-xs outline-none focus:border-[#1f3a2e]" />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <span className="w-16 shrink-0 text-[#1f3a2e]/65">Token</span>
              <input type="password" value={tokenDraft} onChange={(e) => { setTokenDraft(e.target.value); setSettingsDirty(true); setSettingsSaved(false); }} placeholder="KERO_TOKEN" autoComplete="off" className="min-w-0 flex-1 rounded-sm border border-[#1f3a2e]/50 bg-[#fffef5] px-2 py-0.5 text-xs outline-none focus:border-[#1f3a2e]" />
            </label>
            <div className="flex items-center gap-2 text-xs">
              <span className="w-16 shrink-0 text-[#1f3a2e]/65">主动提醒</span>
              <button type="button" disabled={pulseBusy} onClick={() => void togglePulse()} className={`cursor-pointer rounded-sm border border-[#1f3a2e] px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-50 ${pulseEnabled ? 'bg-[#98ea9c]' : 'bg-[#f4ebd0] text-[#1f3a2e]/70'}`}>
                {pulseEnabled ? '开' : '关'}
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="flex shrink-0 items-center gap-1 border-b border-dashed border-[#1f3a2e]/30 bg-[#f9f4e4] px-3 py-1.5">
        {([['all', '全部'], ['incoming', '来信'], ['sent', '寄出']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => { stickBottom.current = true; setFilter(key); }} className={`cursor-pointer rounded-sm border px-2 py-0.5 text-[11px] font-medium transition ${filter === key ? 'border-[#1f3a2e] bg-[#98ea9c]' : 'border-transparent text-[#1f3a2e]/65 hover:border-[#1f3a2e]/30 hover:bg-[#fffef5]'}`}>
            {label}
          </button>
        ))}
      </div>
      {error && <div className="shrink-0 border-b border-[#1f3a2e]/30 bg-[#fde8e8] px-3 py-1 text-[11px] text-[#8c2329]">{error}</div>}

      <main ref={listRef} onScroll={(e) => { const el = e.currentTarget; stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; if (el.scrollTop < 48 && hasMoreRef.current && !loadingRef.current) void loadOlder(); }} className="pixel-scroll flex-1 overflow-y-auto px-3 py-3">
        <div className="flex flex-col gap-3">
          {hasMore && (
            <div className="flex justify-center">
              <button type="button" disabled={loadingMore} onClick={() => void loadOlder()} className="cursor-pointer rounded-sm border border-[#1f3a2e]/40 bg-[#fffef5] px-2.5 py-0.5 text-[11px] text-[#1f3a2e]/75 hover:bg-[#e9f7d6] disabled:opacity-50">
                {loadingMore ? '翻找中…' : '更早的信'}
              </button>
            </div>
          )}
          {grouped.length === 0 && !showWriting && (
            <div className="rounded-sm border border-dashed border-[#1f3a2e]/30 bg-[#fffef5]/60 px-3 py-8 text-center text-xs text-[#1f3a2e]/50">{EMPTY_TEXT[filter]}</div>
          )}
          {grouped.map((g) => (
            <section key={g.key} className="flex flex-col gap-2">
              <div className="flex items-center gap-2 py-0.5">
                <span className="h-px flex-1 border-t border-dashed border-[#1f3a2e]/30" />
                <span className="rounded-sm border border-[#1f3a2e]/25 bg-[#fffef5] px-2 py-0.5 text-[10px] font-medium text-[#1f3a2e]/70">{g.label}</span>
                <span className="h-px flex-1 border-t border-dashed border-[#1f3a2e]/30" />
              </div>
              {g.letters.map((item) => {
                const m = META[item.role];
                return (
                  <article key={item.id} className={`relative overflow-hidden rounded-sm border-2 border-[#1f3a2e] px-3 py-2 shadow-[0_2px_0_rgba(31,58,46,0.18)] ${m.card}`}>
                    <span className={`absolute top-0 bottom-0 left-0 w-1 ${m.stripe}`} />
                    <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-dashed border-[#1f3a2e]/20 pb-1 pl-1">
                      <span className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-medium leading-none ${m.badge}`}>{m.label}</span>
                      <span className="font-mono text-[10px] text-[#1f3a2e]/55">{fmtTime(item.ts)}</span>
                    </div>
                    <div className="pl-1 text-xs leading-relaxed whitespace-pre-wrap break-words">{item.text}</div>
                  </article>
                );
              })}
            </section>
          ))}
          {showWriting && (
            <div className="rounded-sm border border-dashed border-[#1f3a2e]/45 bg-[#fffef5]/80 px-3 py-2 text-[11px] text-[#1f3a2e]/75">
              {writing?.tool ? `Kero 正在用 ${writing.tool} 写回信…` : 'Kero 正在写回信…'}
            </div>
          )}
        </div>
      </main>

      {approvals.length > 0 && (
        <div className="shrink-0 border-t-2 border-[#1f3a2e] bg-[#f7d89c] px-3 py-1.5">
          {approvals.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-2 py-0.5 text-[11px]">
              <span className="min-w-0 flex-1 truncate"><b className="font-bold">{a.tool}</b> {JSON.stringify(a.args)}</span>
              <div className="flex shrink-0 gap-1">
                <button type="button" disabled={approvalBusy === a.id} onClick={() => void resolveApproval(a.id, true)} className="cursor-pointer rounded-sm border border-[#1f3a2e] bg-[#98ea9c] px-2 py-0.5 font-medium disabled:opacity-50">允许</button>
                <button type="button" disabled={approvalBusy === a.id} onClick={() => void resolveApproval(a.id, false)} className="cursor-pointer rounded-sm border border-[#1f3a2e] bg-[#fffef5] px-2 py-0.5 font-medium disabled:opacity-50">拒绝</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <footer className="shrink-0 border-t-2 border-[#1f3a2e] bg-[#fffef5] px-3 py-2">
        <div className="flex items-end gap-2">
          <textarea rows={2} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown} disabled={sending} placeholder="写给 Kero…" className="pixel-scroll pixel-paper max-h-28 min-h-[44px] flex-1 resize-none rounded-sm border border-[#1f3a2e]/50 bg-[#fffef5] px-2 py-1 text-xs leading-[22px] placeholder:text-[#1f3a2e]/35 outline-none focus:border-[#1f3a2e] disabled:opacity-60" />
          <button type="button" disabled={sending || !input.trim()} onClick={() => void submitLetter()} className="h-8 shrink-0 cursor-pointer rounded-sm border-2 border-[#1f3a2e] bg-[#98ea9c] px-3 text-xs font-medium transition hover:bg-[#5ecb75] disabled:cursor-not-allowed disabled:opacity-40">
            {sending ? '寄出中…' : '寄出'}
          </button>
        </div>
      </footer>
    </div>
  );
}
