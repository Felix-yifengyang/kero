import { basename } from 'node:path';
import koffi from 'koffi';
import type { ActiveWindow } from './observer.ts';

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TITLE_BUF_CHARS = 512;
const PATH_BUF_CHARS = 1024;

interface LastInputInfo {
  cbSize: number;
  dwTime: number;
}

const LASTINPUTINFO = koffi.struct('LASTINPUTINFO', {
  cbSize: 'uint32',
  dwTime: 'uint32',
});

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');

const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void* hwnd, uint16_t* buf, int maxCount)');
const GetWindowThreadProcessId = user32.func(
  'uint32_t __stdcall GetWindowThreadProcessId(void* hwnd, _Out_ uint32_t* pid)',
);
const GetLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(_Inout_ LASTINPUTINFO* info)');

const OpenProcess = kernel32.func(
  'void* __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)',
);
const QueryFullProcessImageNameW = kernel32.func(
  'bool __stdcall QueryFullProcessImageNameW(void* handle, uint32_t flags, uint16_t* buf, _Inout_ uint32_t* size)',
);
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* handle)');
const GetTickCount = kernel32.func('uint32_t __stdcall GetTickCount()');

function readProcessName(pid: number): string {
  if (!pid) return 'unknown';
  const handle: unknown = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!handle) return 'unknown';
  try {
    const buf = new Uint16Array(PATH_BUF_CHARS);
    const size: [number] = [PATH_BUF_CHARS];
    const ok = QueryFullProcessImageNameW(handle, 0, buf, size) as boolean;
    if (!ok || !size[0]) return 'unknown';
    const fullPath = Buffer.from(buf.buffer, buf.byteOffset, size[0] * 2).toString('utf16le');
    return basename(fullPath) || 'unknown';
  } finally {
    CloseHandle(handle);
  }
}

/** 读取当前前台窗口的程序名和标题。 */
export function getActiveWindow(): ActiveWindow | null {
  const hwnd: unknown = GetForegroundWindow();
  if (!hwnd) return null;

  const titleBuf = new Uint16Array(TITLE_BUF_CHARS);
  const titleLen = GetWindowTextW(hwnd, titleBuf, TITLE_BUF_CHARS) as number;
  const title =
    titleLen > 0
      ? Buffer.from(titleBuf.buffer, titleBuf.byteOffset, titleLen * 2).toString('utf16le').trim()
      : '';

  const pidOut: [number] = [0];
  GetWindowThreadProcessId(hwnd, pidOut);
  const app = readProcessName(pidOut[0]);

  return { app, title };
}

/** 读取距离上一次键鼠操作已经过去的秒数。 */
export function getIdleSeconds(): number {
  const info: LastInputInfo = { cbSize: koffi.sizeof(LASTINPUTINFO), dwTime: 0 };
  const ok = GetLastInputInfo(info) as boolean;
  if (!ok) return 0;
  const now = GetTickCount() as number;
  const elapsedMs = (now - info.dwTime) >>> 0;
  return Math.floor(elapsedMs / 1000);
}
