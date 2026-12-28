import type { Channel, KeroEvent } from '@kero/shared';
import type { EventBus } from './event-bus.ts';

export interface PulseContext {
  readonly events: readonly KeroEvent[];
  readonly now: number;
  readonly cursorTs: number;
  readonly latestEventId: string;
}

export interface PulseHandleResult {
  readonly acted: boolean;
  readonly reply?: string;
  readonly meta?: Record<string, unknown>;
}

export type PulseHandler = (
  ctx: PulseContext,
) => Promise<PulseHandleResult | void> | PulseHandleResult | void;

export interface PulseOptions {
  readonly bus: EventBus;
  readonly onBatch: PulseHandler;
  readonly channel?: Channel;
  readonly beforeTick?: (now: number) => Promise<void> | void;
  readonly source?: string;
  readonly filter?: (event: KeroEvent) => boolean;
  readonly intervalMs?: number;
  readonly cooldownMs?: number;
}

const PULSE_RAN = 'pulse.ran';
const DEFAULT_SOURCE = 'kero-pulse';
const SELF_PREFIXES = ['pulse.', 'agent.', 'tool.', 'memory.', 'task.', 'approval.'];

const defaultFilter = (event: KeroEvent): boolean =>
  event.type !== 'user.said' && !SELF_PREFIXES.some((prefix) => event.type.startsWith(prefix));

function readPulseMeta(event: KeroEvent): { acted: boolean; cursorTs: number } | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const rec = event.data as Record<string, unknown>;
  const cursorTs = rec['cursorTs'];
  if (typeof cursorTs !== 'number' || !Number.isFinite(cursorTs)) return undefined;
  const rawActed = rec['acted'] ?? rec['spoke'];
  if (typeof rawActed !== 'boolean') return undefined;
  return { acted: rawActed, cursorTs };
}

/** 底座增量巡检器：定时醒来、防重入、游标增量拉取外部事件、冷却控制，把批次交给业务处理器并统一落库推送回复。 */
export class Pulse {
  private readonly bus: EventBus;
  private readonly onBatch: PulseHandler;
  private readonly channel: Channel | undefined;
  private readonly beforeTick: ((now: number) => Promise<void> | void) | undefined;
  private readonly source: string;
  private readonly filter: (event: KeroEvent) => boolean;
  private readonly intervalMs: number;
  private readonly cooldownMs: number;
  private timer: NodeJS.Timeout | undefined;
  private startedAt: number | undefined;
  private running = false;

  constructor(options: PulseOptions) {
    this.bus = options.bus;
    this.onBatch = options.onBatch;
    this.channel = options.channel;
    this.beforeTick = options.beforeTick;
    this.source = options.source ?? DEFAULT_SOURCE;
    this.filter = options.filter ?? defaultFilter;
    this.intervalMs = options.intervalMs ?? 10 * 60_000;
    this.cooldownMs = options.cooldownMs ?? 10 * 60_000;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isEnabled(): boolean {
    return this.timer !== undefined;
  }

  start(): void {
    if (this.timer) return;
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      void this.runOnce().catch((err: unknown) => {
        console.error(`[${this.source}]`, err instanceof Error ? err.message : String(err));
      });
    }, this.intervalMs);
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async runOnce(now = Date.now()): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const latestRuns = await this.bus.query({
        type: PULSE_RAN,
        source: this.source,
        limit: 20,
        order: 'desc',
      });
      let lastCursorTs: number | undefined;
      for (const run of latestRuns) {
        const meta = readPulseMeta(run);
        if (!meta) continue;
        if (lastCursorTs === undefined || meta.cursorTs > lastCursorTs) lastCursorTs = meta.cursorTs;
        if (meta.acted && now - run.ts < this.cooldownMs) return false;
      }

      if (this.beforeTick) {
        await this.beforeTick(now);
      }

      const since = lastCursorTs !== undefined ? lastCursorTs + 1 : (this.startedAt ?? now);
      const candidates = await this.bus.query({ since, order: 'asc' });
      const fresh = candidates.filter(this.filter);
      if (fresh.length === 0) return false;

      const last = fresh[fresh.length - 1]!;
      const result = await this.onBatch({
        events: fresh,
        now,
        cursorTs: last.ts,
        latestEventId: last.id,
      });
      const acted = result?.acted === true;
      const reply = result?.reply?.trim();

      if (acted && reply) {
        await this.bus.emit({
          type: 'agent.replied',
          source: this.source,
          ts: now,
          cause: last.id,
          data: { text: reply, via: 'pulse' },
        });
        if (this.channel) await this.channel.send(reply);
      }

      await this.bus.emit({
        type: PULSE_RAN,
        source: this.source,
        ts: now,
        data: {
          acted,
          cursorTs: last.ts,
          checked: fresh.length,
          ...(result?.meta ?? {}),
        },
      });
      return acted;
    } finally {
      this.running = false;
    }
  }
}
