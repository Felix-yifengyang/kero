import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { focusPet } from '../lib/desktop.ts';

interface QuickInputProps {
  disabled: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}

/** 脚下弹出的单行快捷输入框（支持 × 按钮、全局 Esc、失焦自动收起）。 */
export function QuickInput({ disabled, onSubmit, onClose }: QuickInputProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const mountedAt = Date.now();
    void focusPet();
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    const onBlur = () => {
      if (Date.now() - mountedAt > 180) onCloseRef.current();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = value.trim();
    if (!text || disabled) return;
    setValue('');
    onSubmit(text);
    onClose();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setValue('');
      onClose();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="pixel-box absolute right-1 bottom-1 left-1 flex items-center gap-1 rounded-sm bg-white px-2 py-1"
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        placeholder="说点什么…"
        className="min-w-0 flex-1 bg-transparent text-[12px] text-[#1f3a2e] placeholder:text-[#1f3a2e]/40 focus:outline-none"
      />
      <button
        type="button"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={onClose}
        aria-label="关闭"
        title="关闭"
        className="shrink-0 cursor-pointer px-1 text-[13px] leading-none text-[#1f3a2e]/50 hover:text-[#1f3a2e]"
      >
        ×
      </button>
    </form>
  );
}
