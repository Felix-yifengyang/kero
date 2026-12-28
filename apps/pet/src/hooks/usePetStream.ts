import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type KeroApi } from '@kero/client';

export interface PetLetter {
  readonly id: string;
  readonly ts: number;
  readonly text: string;
  readonly kind: 'reply' | 'pulse' | 'error';
}

const TOKEN_ERROR = '需要配置 Token（可先打开信箱设置）';

/** 订阅服务端 SSE 流，管理未读来信队列、思考/工具状态、审批计数与寄信。 */
export function usePetStream({ api }: { api: KeroApi }) {
  const [online, setOnline] = useState(false);
  const [pulseEnabled, setPulseEnabled] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [sending, setSending] = useState(false);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [unread, setUnread] = useState<readonly PetLetter[]>([]);

  const seenIdsRef = useRef(new Set<string>());
  const onlineRef = useRef(false);

  const pushLetter = useCallback((letter: PetLetter) => {
    if (seenIdsRef.current.has(letter.id)) return;
    seenIdsRef.current.add(letter.id);
    setUnread((prev) => [...prev, letter]);
  }, []);

  const markRead = useCallback((id: string) => {
    setUnread((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const sendLetter = useCallback(async (text: string): Promise<boolean> => {
    if (!text || sending) return false;
    setSending(true); setThinking(true); setActiveTool(null);
    try {
      const reply = await api.sendChat(text, 'pet');
      if (!onlineRef.current && reply.trim()) {
        pushLetter({ id: `reply-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ts: Date.now(), text: reply, kind: 'reply' });
      }
      return true;
    } catch (err) {
      const msg = err instanceof ApiError && err.status === 401 ? TOKEN_ERROR : err instanceof Error ? err.message : '寄信失败';
      pushLetter({ id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ts: Date.now(), text: msg, kind: 'error' });
      return false;
    } finally {
      setSending(false); setThinking(false); setActiveTool(null);
    }
  }, [api, pushLetter, sending]);

  useEffect(() => {
    let active = true;
    const ctrl = new AbortController();
    seenIdsRef.current.clear();
    onlineRef.current = false;
    setOnline(false);

    api.fetchApprovals().then((list) => { if (active) setPendingCount(list.length); }).catch(() => {});

    void api.streamWithRetry(
      ctrl.signal,
      {
        onOpen: () => {
          if (!active) return;
          onlineRef.current = true; setOnline(true);
          void api.getPulse().then((on) => { if (active) setPulseEnabled(on); }).catch(() => {});
        },
        onMessage: (m) => {
          if (!active || m.role === 'user') return;
          setThinking(false); setActiveTool(null);
          pushLetter({ id: m.id, ts: m.ts, text: m.text, kind: m.role === 'pulse' ? 'pulse' : 'reply' });
        },
        onApproval: (ev) => {
          if (active) setPendingCount((n) => (ev.state === 'requested' ? n + 1 : Math.max(0, n - 1)));
        },
        onDelta: () => { if (active) setThinking(true); },
        onToolStatus: (ev) => {
          if (!active) return;
          if (ev.status === 'start') { setThinking(true); setActiveTool(ev.name); }
          else setActiveTool(null);
        },
        onEvent: (name, data) => {
          if (!active || name !== 'pulse' || typeof data !== 'object' || data === null) return;
          const enabled = (data as { enabled?: unknown }).enabled;
          if (typeof enabled === 'boolean') setPulseEnabled(enabled);
        },
      },
      {
        onError: (err) => {
          onlineRef.current = false; setOnline(false);
          if (err instanceof ApiError && err.status === 401) {
            pushLetter({ id: `auth-${Date.now()}`, ts: Date.now(), text: TOKEN_ERROR, kind: 'error' });
            return 'stop';
          }
        },
      },
    );

    return () => { active = false; onlineRef.current = false; ctrl.abort(); };
  }, [api, pushLetter]);

  return { online, pulseEnabled, thinking, sending, activeTool, pendingCount, unread, markRead, sendLetter };
}
