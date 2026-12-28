import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export interface PetStage {
  left: number;
  top: number;
  right: number;
  bottom: number;
  centerX: number;
  winX: number;
  winY: number;
  petLocalX: number;
}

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

export async function getPetStage(): Promise<PetStage | null> {
  if (!isTauri()) return null;
  return invoke<PetStage>('get_pet_stage');
}

export async function placePetWindow(
  centerX: number,
  width: number,
  height: number,
): Promise<PetStage | null> {
  if (!isTauri()) return null;
  return invoke<PetStage>('place_pet_window', { centerX, width, height });
}

export async function movePetWindow(x: number, y: number): Promise<PetStage | null> {
  if (!isTauri()) return null;
  return invoke<PetStage>('move_pet_window', { x, y });
}

export async function focusPet(): Promise<void> {
  if (!isTauri()) return;
  await invoke('focus_pet');
}

export async function openPetMenu(walking: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke('open_pet_menu', { walking });
}

export async function onToggleWalk(handler: () => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen('pet:toggle-walk', () => handler());
}

export async function toggleChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('toggle_chat');
}

export async function setObserver(enabled: boolean, serverUrl: string, token?: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('set_observer', { enabled, serverUrl, token: token || null });
}

export async function showChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('show_chat');
}

export async function hideChat(): Promise<void> {
  if (!isTauri()) return;
  await invoke('hide_chat');
}
