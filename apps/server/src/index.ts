import type { TaskStatus } from '@kero/shared';

export function health(): { ok: boolean; status: TaskStatus } {
  return { ok: true, status: 'pending' };
}

export { createDeepSeekModel, type DeepSeekOptions } from './deepseek.ts';
export { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';
