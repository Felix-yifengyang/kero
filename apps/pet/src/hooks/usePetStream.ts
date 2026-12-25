import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type KeroApi } from '@kero/client';

export interface BubbleState {
  readonly text: string;
  readonly streaming: boolean;
  readonly tool?: string;
}

const BUBBLE_TTL_MS = 8_000;

interface UsePetStreamOptions {
  api: KeroApi;
  pauseAutoHide: boolean;
}

/** 订阅服务端 SSE 流，管理气泡文本、工具状态、审批计数与发送消息。 */
export function usePetStream({ api, pauseAutoHide }: UsePetStreamOptions) {
  const [online, setOnline] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [bubble, setBubble] = useState<BubbleState | null>(null);

  const bubbleTimerRef = useRef<number | undefined>(undefined);
  const bubbleVisible = Boolean(bubble && (bubble.text.trim() || bubble.tool));

  const dismissBubble = useCallback(() => {
    setBubble(null);
  }, []);

  const sendMessage = useCallback(async (text: string) => {
    if (!text || sending) return;
    setSending(true);
    setThinking(true);
    setBubble({ text: '', streaming: true });
    try {
      await api.sendChat(text, 'pet');
    } catch (err) {
      setThinking(false);
      setSpeaking(false);
      const msg =
        err instanceof ApiError && err.status === 401
          ? '需要配置 Token'
          : err instanceof Error
            ? err.message
            : '发送失败';
      setBubble({ text: msg, streaming: false });
    } finally {
      setSending(false);
    }
  }, [api, sending]);

  // 气泡自动消失（流式输出中或 pauseAutoHide 为 true 时暂停倒计时）
  useEffect(() => {
    if (bubbleTimerRef.current) {
      window.clearTimeout(bubbleTimerRef.current);
      bubbleTimerRef.current = undefined;
    }
    if (!bubble || bubble.streaming || pauseAutoHide) return;
    bubbleTimerRef.current = window.setTimeout(() => setBubble(null), BUBBLE_TTL_MS);
    return () => {
      if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    };
  }, [bubble, pauseAutoHide]);

  // SSE 断线重连循环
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
              setSpeaking(false);
              setBubble({ text: m.text, streaming: false });
            },
            onApproval: (ev) => {
              if (!active) return;
              setPendingCount((n) => (ev.state === 'requested' ? n + 1 : Math.max(0, n - 1)));
            },
            onDelta: (ev) => {
              if (!active) return;
              setThinking(false);
              setSpeaking(true);
              setBubble((prev) => {
                const cur = prev?.streaming ? prev.text : '';
                if (!cur && !ev.delta.trim()) return prev;
                return { text: cur + ev.delta, streaming: true };
              });
            },
            onToolStatus: (ev) => {
              if (!active) return;
              if (ev.status === 'start') {
                setThinking(true);
                setBubble((prev) => {
                  const keep = prev?.streaming && prev.text.trim() ? prev.text : '';
                  return { text: keep, streaming: true, tool: ev.name };
                });
              } else {
                setThinking(false);
                setBubble((prev) => {
                  if (!prev) return prev;
                  const { tool: _, ...rest } = prev;
                  return rest;
                });
              }
            },
          });
        } catch (err) {
          if (!active || ctrl.signal.aborted) return;
          setOnline(false);
          if (err instanceof ApiError && err.status === 401) {
            setBubble({ text: '需要配置 Token', streaming: false });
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
      if (timer) window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [api]);

  return {
    online,
    thinking,
    speaking,
    sending,
    pendingCount,
    bubble,
    bubbleVisible,
    dismissBubble,
    sendMessage,
  };
}
