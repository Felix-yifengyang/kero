import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { WindowObserver } from './observer.ts';
import { getActiveWindow, getIdleSeconds } from './win32.ts';

function loadRootEnv(): void {
  const envPath = resolve(import.meta.dirname, '../../../..', '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function main(): void {
  loadRootEnv();
  const serverUrl = process.env['KERO_SERVER_URL']?.trim() || 'http://127.0.0.1:3210';
  const token = process.env['KERO_TOKEN']?.trim() || undefined;
  const pollIntervalMs = parsePositiveInt(process.env['KERO_POLL_MS']?.trim(), 3_000);
  const idleThresholdSec = parsePositiveInt(process.env['KERO_IDLE_SECONDS']?.trim(), 300);
  const extraIgnore = (process.env['KERO_IGNORE_APPS'] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const observer = new WindowObserver({
    serverUrl,
    ...(token ? { token } : {}),
    pollIntervalMs,
    idleThresholdSec,
    ignoreApps: extraIgnore,
    getActiveWindow,
    getIdleSeconds,
  });

  observer.start();
  console.log(`[kero-observer] 已启动 → 上报地址：${serverUrl}/events（每 ${pollIntervalMs / 1000} 秒检查一次）`);

  const shutdown = () => {
    observer.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
