import type { Channel, ChatMessage, KeroEvent, ModelProvider, Tool } from '@kero/shared';
import { summarizeActivity, type EventSummarizer } from './activity.ts';
import type { EventBus } from './event-bus.ts';
import { ToolRunner } from './utils/tool-loop.ts';

export interface PulseOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly tools?: readonly Tool[];
  readonly summarize?: EventSummarizer;
  readonly intervalMs?: number;
  readonly cooldownMs?: number;
  readonly maxToolSteps?: number;
  readonly systemPrompt?: string;
}

const PULSE_RAN = 'pulse.ran';
const SELF_PREFIXES = ['pulse.', 'agent.', 'tool.'];
const DEFAULT_PROMPT = [
  '你是 Kero。现在是你主动检查用户最近活动的时间。',
  '只有确有值得简短提一句的内容时，直接输出那一句话（中文，口语，简短）。',
  '否则只输出 SKIP，不要解释。',
].join('\n');

function readPulseData(event: KeroEvent): { spoke: boolean; cursorTs: number } | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const { spoke, cursorTs } = event.data as Record<string, unknown>;
  if (typeof spoke !== 'boolean' || typeof cursorTs !== 'number' || !Number.isFinite(cursorTs)) return undefined;
  return { spoke, cursorTs };
}

/** 主动心跳：定时醒来，先拦空转（防重入/冷却/无新事件），有必要才问模型。 */
export class Pulse {
  private readonly bus: EventBus;
  private readonly channel: Channel;
  private readonly summarize: EventSummarizer;
  private readonly intervalMs: number;
  private readonly cooldownMs: number;
  private readonly systemPrompt: string;
  private readonly runner: ToolRunner;
  private timer: NodeJS.Timeout | undefined;
  private startedAt: number | undefined;
  private running = false;

  constructor(options: PulseOptions) {
    this.bus = options.bus;
    this.channel = options.channel;
    this.summarize = options.summarize ?? summarizeActivity;
    this.intervalMs = options.intervalMs ?? 10 * 60_000;
    this.cooldownMs = options.cooldownMs ?? 10 * 60_000;
    this.systemPrompt = options.systemPrompt ?? DEFAULT_PROMPT;
    this.runner = new ToolRunner({
      bus: options.bus,
      model: options.model,
      source: 'kero-pulse',
      ...(options.tools ? { tools: options.tools } : {}),
      ...(options.maxToolSteps !== undefined ? { maxToolSteps: options.maxToolSteps } : {}),
    });
  }

  start(): void {
    if (this.timer) return;
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      void this.runOnce().catch((err: unknown) => {
        console.error('[pulse]', err instanceof Error ? err.message : String(err));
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
      const latestRuns = await this.bus.query({ type: PULSE_RAN, limit: 20, order: 'desc' });
      let lastCursorTs: number | undefined;
      for (const run of latestRuns) {
        const meta = readPulseData(run);
        if (!meta) continue;
        if (lastCursorTs === undefined || meta.cursorTs > lastCursorTs) lastCursorTs = meta.cursorTs;
        if (meta.spoke && now - run.ts < this.cooldownMs) return false;
      }

      const since = lastCursorTs !== undefined ? lastCursorTs + 1 : (this.startedAt ?? now);
      const candidates = await this.bus.query({ since, order: 'asc' });
      const fresh = candidates.filter((e) => !SELF_PREFIXES.some((p) => e.type.startsWith(p)));
      if (fresh.length === 0) return false;

      const cursorTs = fresh[fresh.length - 1]!.ts;
      const messages: ChatMessage[] = [
        { role: 'system', content: this.systemPrompt },
        {
          role: 'user',
          content: `当前时间：${new Date(now).toLocaleString('zh-CN', { hour12: false })}\n本段活动统计：\n${JSON.stringify(this.summarize(fresh, now))}`,
        },
      ];

      const reply = (await this.runner.run(messages)).trim();
      const skip = !reply || /^SKIP\b/i.test(reply);
      const pulseEvent = await this.bus.emit({
        type: PULSE_RAN,
        source: 'kero-pulse',
        ts: now,
        data: { spoke: !skip, cursorTs, checked: fresh.length },
      });
      if (skip) return false;

      await this.bus.emit({
        type: 'agent.replied',
        source: 'kero-pulse',
        ts: now,
        cause: pulseEvent.id,
        data: { text: reply },
      });
      await this.channel.send(reply);
      return true;
    } finally {
      this.running = false;
    }
  }
}
