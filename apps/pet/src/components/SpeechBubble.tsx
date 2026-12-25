import type { BubbleState } from '../hooks/usePetStream.ts';

interface SpeechBubbleProps {
  bubble: BubbleState;
  bottom: number;
  onClose: () => void;
}

/** 宠物头顶完整像素气泡（支持滚动与工具状态提示）。 */
export function SpeechBubble({ bubble, bottom, onClose }: SpeechBubbleProps) {
  return (
    <div
      className="pixel-box absolute right-1 left-1 rounded-sm bg-[#fffef5] px-2.5 py-2 text-[12px] leading-relaxed text-[#1f3a2e]"
      style={{ bottom }}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute top-1 right-1 px-1 text-[11px] leading-none text-[#1f3a2e]/50 hover:text-[#1f3a2e]"
        aria-label="关闭"
      >
        ×
      </button>
      {bubble.text.trim() ? (
        <div className="pixel-scroll max-h-[136px] overflow-y-auto pr-3 whitespace-pre-wrap break-words">
          {bubble.text}
        </div>
      ) : (
        <div className="text-[11px] text-[#1f3a2e]/65">
          {bubble.tool ? `调用 ${bubble.tool}...` : '…'}
        </div>
      )}
    </div>
  );
}
