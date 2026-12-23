import { randomUUID } from 'node:crypto';
import type { KeroEvent } from '@kero/shared';
import type { EventBus } from './event-bus.ts';

export type TaskScope = 'main' | 'isolated';
export type TaskState = 'pending' | 'done' | 'failed' | 'cancelled';

export interface TaskRecord {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly runAt: number;
  readonly intervalMs?: number;
  readonly scope: TaskScope;
  readonly status: TaskState;
  readonly createdAt: number;
  readonly lastRunAt?: number;
  readonly error?: string;
}

export interface CreateTaskInput {
  readonly title: string;
  readonly prompt: string;
  readonly runAt: number;
  readonly intervalMs?: number;
  readonly scope?: TaskScope;
}

export interface TaskSchedulerOptions {
  readonly bus: EventBus;
  readonly onDue: (task: TaskRecord) => Promise<unknown>;
}

const TASK_CREATED = 'task.created';
const TASK_UPDATED = 'task.updated';
const MIN_INTERVAL_MS = 10_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

function parseCreated(e: KeroEvent): TaskRecord | undefined {
  if (typeof e.data !== 'object' || e.data === null) return undefined;
  const r = e.data as Record<string, unknown>;
  if (typeof r['taskId'] !== 'string' || typeof r['title'] !== 'string' || typeof r['prompt'] !== 'string' || typeof r['runAt'] !== 'number') {
    return undefined;
  }
  const intervalMs = typeof r['intervalMs'] === 'number' && r['intervalMs'] >= MIN_INTERVAL_MS ? r['intervalMs'] : undefined;
  const scope: TaskScope = r['scope'] === 'isolated' ? 'isolated' : 'main';
  return {
    id: r['taskId'],
    title: r['title'],
    prompt: r['prompt'],
    runAt: r['runAt'],
    ...(intervalMs !== undefined ? { intervalMs } : {}),
    scope,
    status: 'pending',
    createdAt: e.ts,
  };
}

/** 定时任务调度器：基于 EventBus 持久化，单 setTimeout 精确对准最近到期任务。 */
export class TaskScheduler {
  private readonly bus: EventBus;
  private readonly onDue: (task: TaskRecord) => Promise<unknown>;
  private readonly tasks = new Map<string, TaskRecord>();
  private timer: NodeJS.Timeout | undefined;
  private started = false;
  private running = false;

  constructor(options: TaskSchedulerOptions) {
    this.bus = options.bus;
    this.onDue = options.onDue;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const [created, updated] = await Promise.all([
      this.bus.query({ type: TASK_CREATED, order: 'asc', limit: 500 }),
      this.bus.query({ type: TASK_UPDATED, order: 'asc', limit: 1000 }),
    ]);

    this.tasks.clear();
    for (const e of created) {
      const rec = parseCreated(e);
      if (rec) this.tasks.set(rec.id, rec);
    }
    for (const e of updated) {
      if (typeof e.data !== 'object' || e.data === null) continue;
      const r = e.data as Record<string, unknown>;
      const id = r['taskId'];
      const prev = typeof id === 'string' ? this.tasks.get(id) : undefined;
      if (!prev) continue;
      const status = r['status'];
      const nextStatus: TaskState =
        status === 'pending' || status === 'done' || status === 'failed' || status === 'cancelled'
          ? status
          : prev.status;
      this.tasks.set(prev.id, {
        ...prev,
        status: nextStatus,
        ...(typeof r['nextRunAt'] === 'number' ? { runAt: r['nextRunAt'] } : {}),
        ...(typeof r['lastRunAt'] === 'number' ? { lastRunAt: r['lastRunAt'] } : {}),
        ...(typeof r['error'] === 'string' ? { error: r['error'] } : {}),
      });
    }
    this.scheduleNext();
  }

  stop(): void {
    this.started = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  list(): TaskRecord[] {
    return Array.from(this.tasks.values()).sort((a, b) => a.runAt - b.runAt);
  }

  async create(input: CreateTaskInput): Promise<TaskRecord> {
    if (!Number.isFinite(input.runAt)) throw new Error('runAt 必须是有效时间戳');
    if (input.intervalMs !== undefined && (!Number.isFinite(input.intervalMs) || input.intervalMs < MIN_INTERVAL_MS)) {
      throw new Error(`intervalMs 不能小于 ${MIN_INTERVAL_MS}ms`);
    }
    const id = randomUUID().slice(0, 8);
    const scope: TaskScope = input.scope === 'isolated' ? 'isolated' : 'main';
    const record: TaskRecord = {
      id,
      title: input.title.trim(),
      prompt: input.prompt.trim(),
      runAt: Math.round(input.runAt),
      ...(input.intervalMs !== undefined ? { intervalMs: Math.round(input.intervalMs) } : {}),
      scope,
      status: 'pending',
      createdAt: Date.now(),
    };
    await this.bus.emit({
      type: TASK_CREATED,
      source: 'kero-tasks',
      data: {
        taskId: record.id,
        title: record.title,
        prompt: record.prompt,
        runAt: record.runAt,
        ...(record.intervalMs !== undefined ? { intervalMs: record.intervalMs } : {}),
        scope: record.scope,
      },
    });
    this.tasks.set(record.id, record);
    this.scheduleNext();
    return record;
  }

  async cancel(id: string): Promise<boolean> {
    const prev = this.tasks.get(id);
    if (!prev || prev.status !== 'pending') return false;
    await this.bus.emit({
      type: TASK_UPDATED,
      source: 'kero-tasks',
      data: { taskId: id, status: 'cancelled' },
    });
    this.tasks.set(id, { ...prev, status: 'cancelled' });
    this.scheduleNext();
    return true;
  }

  private scheduleNext(): void {
    if (!this.started) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;

    let earliest: number | undefined;
    for (const task of this.tasks.values()) {
      if (task.status !== 'pending') continue;
      if (earliest === undefined || task.runAt < earliest) earliest = task.runAt;
    }
    if (earliest === undefined) return;

    const delay = Math.min(MAX_TIMEOUT_MS, Math.max(0, earliest - Date.now()));
    this.timer = setTimeout(() => {
      void this.flushDue();
    }, delay);
  }

  private async flushDue(): Promise<void> {
    if (!this.started || this.running) return;
    this.running = true;
    try {
      const now = Date.now();
      const due = this.list().filter((t) => t.status === 'pending' && t.runAt <= now);
      for (const task of due) {
        const cur = this.tasks.get(task.id);
        if (!cur || cur.status !== 'pending') continue;
        try {
          await this.onDue(cur);
          if (cur.intervalMs !== undefined) {
            const nextRunAt = Date.now() + cur.intervalMs;
            await this.bus.emit({
              type: TASK_UPDATED,
              source: 'kero-tasks',
              data: { taskId: cur.id, status: 'pending', lastRunAt: now, nextRunAt },
            });
            this.tasks.set(cur.id, { ...cur, runAt: nextRunAt, lastRunAt: now });
          } else {
            await this.bus.emit({
              type: TASK_UPDATED,
              source: 'kero-tasks',
              data: { taskId: cur.id, status: 'done', lastRunAt: now },
            });
            this.tasks.set(cur.id, { ...cur, status: 'done', lastRunAt: now });
          }
        } catch (err: unknown) {
          const error = (err instanceof Error ? err.message : String(err)).slice(0, 200);
          console.error('[kero-tasks]', cur.id, error);
          if (cur.intervalMs !== undefined) {
            const nextRunAt = Date.now() + cur.intervalMs;
            await this.bus.emit({
              type: TASK_UPDATED,
              source: 'kero-tasks',
              data: { taskId: cur.id, status: 'pending', lastRunAt: now, nextRunAt, error },
            });
            this.tasks.set(cur.id, { ...cur, runAt: nextRunAt, lastRunAt: now, error });
          } else {
            await this.bus.emit({
              type: TASK_UPDATED,
              source: 'kero-tasks',
              data: { taskId: cur.id, status: 'failed', lastRunAt: now, error },
            });
            this.tasks.set(cur.id, { ...cur, status: 'failed', lastRunAt: now, error });
          }
        }
      }
    } finally {
      this.running = false;
      this.scheduleNext();
    }
  }
}
