import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, KeroApi } from '@kero/client';
import { isTauri, startDrag, toggleChat } from '../bridge/desktop.ts';
import { ChatView } from '../chat/ChatView.tsx';
import { PetAvatar, type PetState } from './PetAvatar.tsx';

const TOKEN_KEY = 'kero_token';
const resolveServerUrl = () =>
  (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');

export function PetView() {
  const serverUrl = useMemo(resolveServerUrl, []);
  const token = useMemo(() => {
    try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
  }, []);
  const api = useMemo(() => new KeroApi({ serverUrl, token }), [serverUrl, token]);

  const [online, setOnline] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [browserChatOpen, setBrowserChatOpen] = useState(false);

  const speakTimer = useRef<number | undefined>(undefined);
  const toastTimer = useRef<number | undefined>(undefined);
  const dragOrigin = useRef<{ x: number; y: number; dragged: boolean } | null>(null);

  const flashSpeak = (text?: string) => {
    setSpeaking(true);
    if (speakTimer.current) window.clearTimeout(speakTimer.current);
    speakTimer.current = window.setTimeout(() => setSpeaking(false), 1800);
    if (text) {
      setToast(text.length > 26 ? `${text.slice(0, 26)}…` : text);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 4500);
    }
  };

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let attempt = 0;
    const ctrl = new AbortController();

    api.fetchApprovals()
      .then((list) => { if (active) setPendingCount(list.length); })
      .catch(() => {});

    (async () => {
      while (active) {
        try {
          await api.consumeStream(ctrl.signal, {
            onOpen: () => { if (active) { attempt = 0; setOnline(true); } },
            onMessage: (m) => {
              if (!active || m.role === 'user') return;
              setThinking(false);
              flashSpeak(m.text);
            },
            onApproval: (ev) => {
              if (!active) return;
              setPendingCount((n) => (ev.state === 'requested' ? n + 1 : Math.max(0, n - 1)));
            },
            onDelta: () => { if (active) { setThinking(false); flashSpeak(); } },
            onToolStatus: (ev) => { if (active) setThinking(ev.status === 'start'); },
          });
        } catch (err) {
          if (!active || ctrl.signal.aborted) return;
          setOnline(false);
          if (err instanceof ApiError && err.status === 401) {
            setToast('需要 Token');
            return;
          }
        }
        if (!active) return;
        await new Promise<void>((r) => { timer = window.setTimeout(r, Math.min(1000 * 2 ** attempt++, 10_000)); });
      }
    })();

    return () => {
      active = false;
      if (timer) window.clearTimeout(timer);
      if (speakTimer.current) window.clearTimeout(speakTimer.current);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      ctrl.abort();
    };
  }, [api]);

  const petState: PetState = !online
    ? 'offline'
    : pendingCount > 0
      ? 'approval'
      : thinking
        ? 'thinking'
        : speaking
          ? 'speaking'
          : 'idle';

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragOrigin.current = { x: e.clientX, y: e.clientY, dragged: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const o = dragOrigin.current;
    if (!o || o.dragged) return;
    if (Math.hypot(e.clientX - o.x, e.clientY - o.y) > 4) {
      o.dragged = true;
      void startDrag();
    }
  };

  const onPointerUp = () => {
    const o = dragOrigin.current;
    dragOrigin.current = null;
    if (!o || o.dragged) return;
    setToast(null);
    if (isTauri()) void toggleChat();
    else setBrowserChatOpen((v) => !v);
  };

  const petNode = (
    <div className="flex h-full w-full flex-col items-center justify-end pb-3">
      {toast && (
        <div
          onClick={() => (isTauri() ? void toggleChat() : setBrowserChatOpen(true))}
          className="mb-1 max-w-[164px] cursor-pointer truncate rounded-xl border border-zinc-200 bg-white/95 px-2.5 py-1 text-[11px] text-zinc-800 shadow-md dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-100"
        >
          {toast}
        </div>
      )}
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { dragOrigin.current = null; }}
        className="cursor-grab active:cursor-grabbing"
      >
        <PetAvatar state={petState} />
      </div>
    </div>
  );

  if (isTauri()) return petNode;

  return (
    <div className="flex h-full w-full items-end justify-end gap-3 bg-zinc-200/70 p-4 dark:bg-zinc-900">
      {browserChatOpen && (
        <div className="h-[520px] w-[360px] overflow-hidden rounded-2xl border border-zinc-300 shadow-xl dark:border-zinc-700">
          <ChatView onClose={() => setBrowserChatOpen(false)} />
        </div>
      )}
      <div className="h-[210px] w-[180px] shrink-0">{petNode}</div>
    </div>
  );
}
