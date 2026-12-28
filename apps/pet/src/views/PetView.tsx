import { type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { CLIENT_SETTINGS_KEYS, type ClientSettings, DEFAULT_SERVER_URL as FALLBACK_URL, KeroApi, loadClientSettings } from '@kero/client';
import { isTauri, openPetMenu, setObserver, toggleChat } from '../lib/desktop.ts';
import { MailboxView } from './MailboxView.tsx';
import { ActionBar } from '../components/ActionBar.tsx';
import { LetterCard, type LetterCardMode } from '../components/LetterCard.tsx';
import { ENVELOPE_W, PixelEnvelope } from '../components/PixelEnvelope.tsx';
import { type PetAction, PixelPet } from '../components/PixelPet.tsx';
import { usePetStream } from '../hooks/usePetStream.ts';
import {
  COMPACT_H,
  COMPACT_W,
  EXPANDED_H,
  EXPANDED_W,
  PET_BOX,
  usePetWalker,
} from '../hooks/usePetWalker.ts';

const DEFAULT_SERVER_URL = (import.meta.env.VITE_KERO_SERVER_URL?.trim() || FALLBACK_URL).replace(/\/$/, '');

interface DragOrigin {
  pointerId: number;
  clientX: number;
  clientY: number;
  screenX: number;
  screenY: number;
  dragged: boolean;
}

export function PetView() {
  const [settings, setSettings] = useState<ClientSettings>(() => loadClientSettings(DEFAULT_SERVER_URL));
  const api = useMemo(() => new KeroApi({ serverUrl: settings.serverUrl, token: settings.token }), [settings]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CLIENT_SETTINGS_KEYS.serverUrl || e.key === CLIENT_SETTINGS_KEYS.token) {
        setSettings(loadClientSettings(DEFAULT_SERVER_URL));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const [card, setCard] = useState<LetterCardMode | null>(null);
  const [draft, setDraft] = useState('');
  const [hovered, setHovered] = useState(false);
  const [browserChatOpen, setBrowserChatOpen] = useState(false);
  const dragOriginRef = useRef<DragOrigin | null>(null);
  const leaveTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => {
    if (leaveTimerRef.current !== undefined) window.clearTimeout(leaveTimerRef.current);
  }, []);

  const stream = usePetStream({ api });

  useEffect(() => {
    void setObserver(stream.pulseEnabled, settings.serverUrl, settings.token);
  }, [stream.pulseEnabled, settings.serverUrl, settings.token]);

  useEffect(() => () => { void setObserver(false, ''); }, []);

  const expanded = card !== null;
  const walker = usePetWalker({
    expanded,
    paused: hovered || expanded || stream.thinking,
  });

  const action: PetAction = walker.airState === 'grab'
    ? 'grab'
    : walker.airState === 'fall'
      ? 'fall'
      : stream.thinking || stream.sending
        ? 'think'
        : hovered || expanded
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
      setCard(null);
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

  const openNextLetter = () => {
    const next = stream.unread[0];
    if (!next) {
      setCard(null);
      return;
    }
    stream.markRead(next.id);
    setCard({ kind: 'read', letter: next });
  };

  const handleSendLetter = (text: string) => {
    setDraft('');
    setCard(null);
    void stream.sendLetter(text).then((ok) => {
      if (!ok) setDraft((cur) => cur || text);
    });
  };

  const winW = expanded ? EXPANDED_W : COMPACT_W;
  const winH = expanded ? EXPANDED_H : COMPACT_H;
  const spriteLeft = Math.max(4, Math.min(winW - PET_BOX - 4, walker.petLocalX - PET_BOX / 2));
  const showBar = hovered && walker.airState === 'ground' && card === null;
  const showEnvelope = stream.unread.length > 0 && card === null && walker.airState === 'ground';
  const envLeft = Math.max(4, Math.min(winW - ENVELOPE_W - 4, spriteLeft + PET_BOX / 2 - ENVELOPE_W / 2));

  const petStageNode = (
    <div
      className="relative h-full w-full"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onContextMenu={onContextMenu}
    >
      {card && (
        <LetterCard
          mode={card}
          draft={draft}
          onDraftChange={setDraft}
          sending={stream.sending}
          moreUnread={stream.unread.length}
          bottom={86}
          onSend={handleSendLetter}
          onReply={() => setCard({ kind: 'compose' })}
          onNext={openNextLetter}
          onClose={() => setCard(null)}
        />
      )}

      {showEnvelope && (
        <PixelEnvelope
          left={envLeft}
          bottom={67}
          count={stream.unread.length}
          floating={!showBar}
          onOpen={openNextLetter}
        />
      )}

      {!showBar && !showEnvelope && card === null && stream.activeTool && (
        <div
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-sm border border-[#1f3a2e] bg-[#fffef5] px-1.5 py-0.5 text-[10px] leading-none whitespace-nowrap text-[#1f3a2e]"
          style={{ bottom: 88 }}
        >
          {stream.activeTool}…
        </div>
      )}

      {showBar && (
        <ActionBar
          centerX={spriteLeft + PET_BOX / 2}
          winW={winW}
          bottom={showEnvelope ? 91 : 82}
          flat={showEnvelope}
          walkEnabled={walker.walkEnabled}
          onTalk={() => setCard({ kind: 'compose' })}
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
        style={{ left: spriteLeft, bottom: 4, width: PET_BOX, height: PET_BOX }}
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
    </div>
  );

  if (isTauri()) return petStageNode;

  return (
    <div className="relative h-full w-full overflow-hidden bg-zinc-200/80 dark:bg-zinc-900">
      {browserChatOpen && (
        <div className="absolute right-4 bottom-32 h-[480px] w-[360px] overflow-hidden rounded-2xl border border-zinc-300 shadow-xl dark:border-zinc-700">
          <MailboxView onClose={() => setBrowserChatOpen(false)} />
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
