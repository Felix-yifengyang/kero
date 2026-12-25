import { type PointerEvent, useMemo, useRef, useState } from 'react';
import { KeroApi } from '@kero/client';
import { isTauri, openPetMenu, startDrag, toggleChat } from '../lib/desktop.ts';
import { ChatView } from './ChatView.tsx';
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

export function PetView() {
  const serverUrl = useMemo(resolveServerUrl, []);
  const token = useMemo(() => {
    try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; }
  }, []);
  const api = useMemo(() => new KeroApi({ serverUrl, token }), [serverUrl, token]);

  const [inputOpen, setInputOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [browserChatOpen, setBrowserChatOpen] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null);

  const stream = usePetStream({ api, pauseAutoHide: hovered || inputOpen });
  const expanded = stream.bubbleVisible || inputOpen;
  const walker = usePetWalker({
    expanded,
    paused: hovered || inputOpen || stream.thinking || stream.speaking || expanded,
  });

  const action: PetAction = stream.thinking || stream.sending
    ? 'think'
    : stream.speaking
      ? 'talk'
      : stream.bubble || hovered || inputOpen
        ? 'idle'
        : walker.walkEnabled && walker.mode === 'walk'
          ? 'walk'
          : 'sit';

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragOriginRef.current = { x: e.clientX, y: e.clientY, dragged: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const o = dragOriginRef.current;
    if (!o || o.dragged) return;
    if (Math.hypot(e.clientX - o.x, e.clientY - o.y) > 4) {
      o.dragged = true;
      walker.markDragging();
      void startDrag();
    }
  };

  const onPointerUp = () => {
    const o = dragOriginRef.current;
    dragOriginRef.current = null;
    if (!o || o.dragged) return;
    setInputOpen((v) => !v);
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (isTauri()) void openPetMenu(walker.walkEnabled);
    else setBrowserChatOpen((v) => !v);
  };

  const winW = expanded ? EXPANDED_W : COMPACT_W;
  const winH = expanded ? EXPANDED_H : COMPACT_H;
  const spriteLeft = Math.max(4, Math.min(winW - PET_BOX - 4, walker.petLocalX - PET_BOX / 2));

  const petStageNode = (
    <div
      className="relative h-full w-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onContextMenu={onContextMenu}
    >
      {stream.bubbleVisible && stream.bubble && (
        <SpeechBubble
          bubble={stream.bubble}
          bottom={inputOpen ? 128 : 90}
          onClose={stream.dismissBubble}
        />
      )}

      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { dragOriginRef.current = null; }}
        className="absolute flex cursor-pointer items-end justify-center active:cursor-grabbing"
        style={{ left: spriteLeft, bottom: inputOpen ? 42 : 4, width: PET_BOX, height: PET_BOX }}
      >
        <PixelPet
          action={action}
          facing={walker.facing}
          offline={!stream.online}
          hasApproval={stream.pendingCount > 0}
          size={76}
          onApprovalClick={() => void (isTauri() ? toggleChat() : setBrowserChatOpen(true))}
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
        className="absolute bottom-10"
        style={{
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
