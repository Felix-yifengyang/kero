import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { KeroApi } from '@kero/client';
import { isTauri, openPetMenu, toggleChat } from '../lib/desktop.ts';
import { ChatView } from './ChatView.tsx';
import { ActionBar } from '../components/ActionBar.tsx';
import { type PetAction, PixelPet } from '../components/PixelPet.tsx';
import { QuickInput } from '../components/QuickInput.tsx';
import { SpeechBubble } from '../components/SpeechBubble.tsx';
import { usePetStream } from '../hooks/usePetStream.ts';
import {
  COMPACT_H,
  COMPACT_W,
  EXPANDED_H,
  EXPANDED_W,
  PET_BOX,
  usePetWalker,
} from '../hooks/usePetWalker.ts';

const TOKEN_KEY = 'kero_token';
const resolveServerUrl = () =>
  (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');

interface DragOrigin {
  pointerId: number;
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
  dragged: boolean;
}

export function PetView() {
  const serverUrl = useMemo(resolveServerUrl, []);
  const token = useMemo(() => {
    try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
  }, []);
  const api = useMemo(() => new KeroApi({ serverUrl, token }), [serverUrl, token]);

  const [inputOpen, setInputOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [browserChatOpen, setBrowserChatOpen] = useState(false);
  const dragOriginRef = useRef<DragOrigin | null>(null);
  const leaveTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (leaveTimerRef.current !== undefined) window.clearTimeout(leaveTimerRef.current);
  }, []);

  const stream = usePetStream({ api, pauseAutoHide: hovered || inputOpen });
  const expanded = stream.bubbleVisible || inputOpen;
  const walker = usePetWalker({
    expanded,
    paused: hovered || inputOpen || stream.thinking || stream.speaking || expanded,
  });

  const action: PetAction = walker.airState === 'grab'
    ? 'grab'
    : walker.airState === 'fall'
      ? 'fall'
      : stream.thinking || stream.sending
        ? 'think'
        : stream.speaking
          ? 'talk'
          : stream.bubble || hovered || inputOpen
            ? 'idle'
            : walker.walkEnabled && walker.mode === 'walk'
              ? 'walk'
              : 'sit';

  const onMouseEnter = () => {
    if (leaveTimerRef.current !== undefined) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = undefined;
    }
    setHovered(true);
  };

  const onMouseLeave = () => {
    if (leaveTimerRef.current !== undefined) window.clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = undefined;
      setHovered(false);
    }, 160);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragOriginRef.current = {
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.screenX,
      screenY: e.screenY,
      dragged: false,
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const o = dragOriginRef.current;
    if (!o || o.pointerId !== e.pointerId) return;
    if (!o.dragged) {
      if (Math.hypot(e.clientX - o.clientX, e.clientY - o.clientY) <= 4) return;
      o.dragged = true;
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      setInputOpen(false);
      walker.beginGrab(o.screenX, o.screenY);
    }
    walker.updateGrab(e.screenX, e.screenY);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const o = dragOriginRef.current;
    if (!o || o.pointerId !== e.pointerId) return;
    dragOriginRef.current = null;
    if (o.dragged) {
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      walker.endGrab();
    }
  };

  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    const o = dragOriginRef.current;
    if (!o || o.pointerId !== e.pointerId) return;
    dragOriginRef.current = null;
    if (o.dragged) walker.endGrab();
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isTauri()) void openPetMenu(walker.walkEnabled);
    else setBrowserChatOpen((v) => !v);
  };

  const openHistory = () => {
    if (isTauri()) void toggleChat();
    else setBrowserChatOpen((v) => !v);
  };

  const winW = expanded ? EXPANDED_W : COMPACT_W;
  const winH = expanded ? EXPANDED_H : COMPACT_H;
  const spriteLeft = Math.max(4, Math.min(winW - PET_BOX - 4, walker.petLocalX - PET_BOX / 2));
  const showBar = hovered && walker.airState === 'ground' && !inputOpen;

  const petStageNode = (
    <div
      className="relative h-full w-full"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onContextMenu={onContextMenu}
    >
      {stream.bubbleVisible && stream.bubble && (
        <SpeechBubble
          bubble={stream.bubble}
          bottom={inputOpen ? 128 : showBar ? 122 : 90}
          onClose={stream.dismissBubble}
        />
      )}

      {showBar && (
        <ActionBar
          centerX={spriteLeft + PET_BOX / 2}
          winW={winW}
          bottom={82}
          walkEnabled={walker.walkEnabled}
          onTalk={() => setInputOpen(true)}
          onHistory={openHistory}
          onToggleWalk={walker.toggleWalk}
        />
      )}

      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className={`absolute flex items-end justify-center ${
          walker.airState === 'grab' ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        style={{ left: spriteLeft, bottom: inputOpen ? 42 : 4, width: PET_BOX, height: PET_BOX }}
      >
        <PixelPet
          action={action}
          facing={walker.facing}
          offline={!stream.online}
          hasApproval={stream.pendingCount > 0}
          size={76}
          onApprovalClick={openHistory}
        />
      </div>

      {inputOpen && (
        <QuickInput
          disabled={stream.sending}
          onSubmit={(text) => void stream.sendMessage(text)}
          onClose={() => setInputOpen(false)}
        />
      )}
    </div>
  );

  if (isTauri()) return petStageNode;

  return (
    <div className="relative h-full w-full overflow-hidden bg-zinc-200/80 dark:bg-zinc-900">
      {browserChatOpen && (
        <div className="absolute right-4 bottom-32 h-[480px] w-[360px] overflow-hidden rounded-2xl border border-zinc-300 shadow-xl dark:border-zinc-700">
          <ChatView onClose={() => setBrowserChatOpen(false)} />
        </div>
      )}
      <div
        className="absolute"
        style={{
          bottom: 40 + walker.browserY,
          left: Math.max(0, Math.min(window.innerWidth - winW, walker.browserX - winW / 2)),
          width: winW,
          height: winH,
        }}
      >
        {petStageNode}
      </div>
      <div className="absolute right-0 bottom-0 left-0 h-10 bg-zinc-800/80" />
    </div>
  );
}
