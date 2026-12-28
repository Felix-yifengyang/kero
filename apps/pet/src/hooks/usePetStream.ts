import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type KeroApi } from '@kero/client';

export interface PetLetter {
  readonly id: string;
  readonly ts: number;
  readonly text: string;
  readonly kind: 'reply' | 'pulse' | 'error';
}

interface UsePetStreamOptions {
  api: KeroApi;
}

/** 订阅服务端 SSE 流，管理未读来信队列、思考/工具状态、审批计数与寄信。 */
export function usePetStream({ api }: UsePetStreamOptions) {
  const [online, setOnline] = useState(false);
  const [pulseEnabled, setPulseEnabled] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [unread, setUnread] = useState<readonly PetLetter[]>([]);

  const seenIdsRef = useRef(new Set<string>());
  const onlineRef = useRef(false);
  const sseReceivedRef = useRef(false);

  const pushLetter = useCallback((letter: PetLetter) => {
    if (seenIdsRef.current.has(letter.id)) return;
    seenIdsRef.current.add(letter.id);
    setUnread((prev) => [...prev, letter]);
  }, []);

  const markRead = useCallback((id: string) => {
    setUnread((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const sendLetter = useCallback(
    async (text: string): Promise<boolean> => {
      if (!text || sending) return false;
      setSending(true);
      setThinking(true);
      setActiveTool(null);
      sseReceivedRef.current = false;
      try {
        const reply = await api.sendChat(text, 'pet');
        if (!onlineRef.current && !sseReceivedRef.current && reply.trim()) {
          pushLetter({
            id: `reply-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            ts: Date.now(),
            text: reply,
            kind: 'reply',
          });
        }
        return true;
      } catch (err) {
        const msg =
          err instanceof ApiError && err.status === 401
            ? '需要配置 Token（可先打开信箱设置）'
            : err instanceof Error
              ? err.message
              : '寄信失败';
        pushLetter({
          id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ts: Date.now(),
          text: msg,
          kind: 'error',
        });
        return false;
      } finally {
        setSending(false);
        setThinking(false);
        setActiveTool(null);
      }
    },
    [api, pushLetter, sending],
  );

  // SSE 断线重连循环
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let attempt = 0;
    const ctrl = new AbortController();

    api
      .fetchApprovals()
      .then((list) => {
        if (active) setPendingCount(list.length);
      })
      .catch(() => {});

    (async () => {
      while (active) {
        try {
          await api.consumeStream(ctrl.signal, {
            onOpen: () => {
              if (!active) return;
              attempt = 0;
              onlineRef.current = true;
              setOnline(true);
              void api.getPulse().then((on) => { if (active) setPulseEnabled(on); }).catch(() => {});
            },
            onMessage: (m) => {
              if (!active || m.role === 'user') return;
              sseReceivedRef.current = true;
              setThinking(false);
              setActiveTool(null);
              pushLetter({
                id: m.id,
                ts: m.ts,
                text: m.text,
                kind: m.role === 'pulse' ? 'pulse' : 'reply',
              });
            },
            onApproval: (ev) => {
              if (!active) return;
              setPendingCount((n) => (ev.state === 'requested' ? n + 1 : Math.max(0, n - 1)));
            },
            onDelta: () => {
              if (!active) return;
              setThinking(true);
            },
            onToolStatus: (ev) => {
              if (!active) return;
              if (ev.status === 'start') {
                setThinking(true);
                setActiveTool(ev.name);
              } else {
                setActiveTool(null);
              }
            },
            onEvent: (name, data) => {
              if (!active || name !== 'pulse' || typeof data !== 'object' || data === null) return;
              const enabled = (data as { enabled?: unknown }).enabled;
              if (typeof enabled === 'boolean') setPulseEnabled(enabled);
            },
          });
        } catch (err) {
          if (!active || ctrl.signal.aborted) return;
          onlineRef.current = false;
          setOnline(false);
          if (err instanceof ApiError && err.status === 401) {
            pushLetter({
              id: `auth-${Date.now()}`,
              ts: Date.now(),
              text: '需要配置 Token（可先打开信箱设置）',
              kind: 'error',
            });
            return;
          }
        }
        if (!active) return;
        await new Promise<void>((r) => {
          timer = window.setTimeout(r, Math.min(1000 * 2 ** attempt++, 10_000));
        });
      }
    })();

    return () => {
      active = false;
      onlineRef.current = false;
      if (timer) window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [api, pushLetter]);

  return {
    online,
    pulseEnabled,
    thinking,
    sending,
    activeTool,
    pendingCount,
    unread,
    markRead,
    sendLetter,
  };
}
