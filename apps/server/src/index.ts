import type { TaskStatus } from '@kero/shared';

export function health(): { ok: boolean; status: TaskStatus } {
  return { ok: true, status: 'pending' };
}
