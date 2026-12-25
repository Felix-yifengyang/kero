import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { focusPet } from '../lib/desktop.ts';

interface QuickInputProps {
  disabled: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}

/** 点击宠物后在脚下弹出的单行快捷输入框。 */
export function QuickInput({ disabled, onSubmit, onClose }: QuickInputProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void focusPet();
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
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
      className="pixel-box absolute right-1 bottom-1 left-1 flex items-center rounded-sm bg-white px-2 py-1"
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        placeholder="说点什么…"
        className="w-full bg-transparent text-[12px] text-[#1f3a2e] placeholder:text-[#1f3a2e]/40 focus:outline-none"
      />
    </form>
  );
}
