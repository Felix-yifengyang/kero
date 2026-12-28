import { type FormEvent, type KeyboardEvent, useEffect, useRef } from 'react';
import type { PetLetter } from '../hooks/usePetStream.ts';
import { focusPet } from '../lib/desktop.ts';

export type LetterCardMode = { readonly kind: 'compose' } | { readonly kind: 'read'; readonly letter: PetLetter };

interface LetterCardProps {
  mode: LetterCardMode;
  draft: string;
  onDraftChange: (value: string) => void;
  sending: boolean;
  moreUnread: number;
  bottom: number;
  onSend: (text: string) => void;
  onReply: () => void;
  onNext: () => void;
  onClose: () => void;
}

const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const BTN = 'cursor-pointer rounded-sm border-2 border-[#1f3a2e] px-2.5 py-0.5 text-[11px] font-medium text-[#1f3a2e] transition';

/** 像素信纸浮卡：支持写信寄出与拆信阅读（可顺手回信或续读下一封）。 */
export function LetterCard({ mode, draft, onDraftChange, sending, moreUnread, bottom, onSend, onReply, onNext, onClose }: LetterCardProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (mode.kind !== 'compose') return;
    void focusPet();
    const id = window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    }, 30);
    return () => window.clearTimeout(id);
  }, [mode.kind]);

  const submit = () => { const text = draft.trim(); if (text && !sending) onSend(text); };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const closeBtn = (
    <button type="button" onClick={onClose} aria-label="关闭" className="cursor-pointer px-1 text-[13px] leading-none text-[#1f3a2e]/50 hover:text-[#1f3a2e]">×</button>
  );

  if (mode.kind === 'compose') {
    return (
      <form
        onSubmit={(e: FormEvent) => { e.preventDefault(); submit(); }}
        onPointerDown={(e) => e.stopPropagation()}
        className="pixel-box absolute right-1 left-1 z-30 flex flex-col gap-2 rounded-sm bg-[#fffef5] p-2.5 text-[#1f3a2e]"
        style={{ bottom }}
      >
        <div className="flex items-center justify-between border-b border-dashed border-[#1f3a2e]/25 pb-1">
          <span className="text-[11px] font-medium tracking-wide">写给 Kero</span>
          {closeBtn}
        </div>
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={sending}
          rows={5}
          placeholder="写点什么…"
          className="pixel-scroll pixel-paper h-[116px] w-full resize-none bg-transparent text-[12px] leading-[22px] text-[#1f3a2e] placeholder:text-[#1f3a2e]/35 focus:outline-none disabled:opacity-60"
        />
        <div className="flex justify-end">
          <button type="submit" disabled={sending || !draft.trim()} className={`${BTN} bg-[#98ea9c] px-3 hover:bg-[#5ecb75] disabled:cursor-not-allowed disabled:opacity-40`}>
            {sending ? '寄出中…' : '寄出'}
          </button>
        </div>
      </form>
    );
  }

  const { letter } = mode;
  const headerLabel = letter.kind === 'pulse' ? 'Kero · 来信' : letter.kind === 'error' ? '未能寄达' : 'Kero 回信';
  return (
    <div onPointerDown={(e) => e.stopPropagation()} className="pixel-box absolute right-1 left-1 z-30 flex flex-col gap-2 rounded-sm bg-[#fffef5] p-2.5 text-[#1f3a2e]" style={{ bottom }}>
      <div className="flex items-center justify-between gap-2 border-b border-dashed border-[#1f3a2e]/25 pb-1">
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className="font-medium">{headerLabel}</span>
          <span className="font-mono text-[10px] text-[#1f3a2e]/50">{fmtTime(letter.ts)}</span>
          {moreUnread > 0 && <span className="rounded-sm bg-[#f4ebd0] px-1 text-[10px] text-[#1f3a2e]/75">+{moreUnread}</span>}
        </div>
        {closeBtn}
      </div>
      <div className="pixel-scroll max-h-[126px] min-h-[56px] overflow-y-auto pr-1 text-[12px] leading-relaxed whitespace-pre-wrap break-words">
        {letter.text}
      </div>
      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <button type="button" onClick={onReply} className={`${BTN} bg-[#fffef5] hover:bg-[#c7f4cb]`}>回信</button>
        {moreUnread > 0
          ? <button type="button" onClick={onNext} className={`${BTN} bg-[#98ea9c] hover:bg-[#5ecb75]`}>下一封</button>
          : <button type="button" onClick={onClose} className={`${BTN} bg-[#f4ebd0] hover:bg-[#e6dcc0]`}>收好</button>}
      </div>
    </div>
  );
}
