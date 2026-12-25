import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function startDrag(): Promise<void> {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // 忽略窗口拖拽取消
  }
}

export async function toggleChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('toggle_chat');
}

export async function showChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('show_chat');
}

export async function hideChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('hide_chat');
}
