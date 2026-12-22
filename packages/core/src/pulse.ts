import type {
  Channel,
  ChatMessage,
  KeroEvent,
  ModelProvider,
  Tool,
  ToolCall,
  ToolDefinition,
} from '@kero/shared';
import { summarizeActivity, type EventSummarizer } from './activity.ts';
import type { EventBus } from './event-bus.ts';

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

const DEFAULT_INTERVAL_MS = 10 * 60_000;
const DEFAULT_COOLDOWN_MS = 10 * 60_000;
const DEFAULT_MAX_TOOL_STEPS = 5;

const PULSE_RAN = 'pulse.ran';
const TOOL_CALLED = 'tool.called';
const SELF_PREFIXES = ['pulse.', 'agent.', 'tool.'];

const DEFAULT_SYSTEM_PROMPT = [
  '你是 Kero。现在是你主动检查用户最近活动的时间。',
  '只有确有值得简短提一句的内容时，直接输出那一句话（中文，口语，简短）。',
  '否则只输出 SKIP，不要解释。',
].join('\n');

function isSelfEvent(type: string): boolean {
  return SELF_PREFIXES.some((prefix) => type.startsWith(prefix));
}

function readPulseData(event: KeroEvent): { spoke: boolean; cursorTs: number } | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const record = event.data as Record<string, unknown>;
  const spoke = record['spoke'];
  const cursorTs = record['cursorTs'];
  if (typeof spoke !== 'boolean' || typeof cursorTs !== 'number' || !Number.isFinite(cursorTs)) {
    return undefined;
  }
  return { spoke, cursorTs };
}

/** 主动心跳：定时醒来，先拦空转（防重入/冷却/无新事件），有必要才问模型。 */
export class Pulse {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly channel: Channel;
  private readonly tools: Map<string, Tool>;
  private readonly toolDefinitions: ToolDefinition[];
  private readonly summarize: EventSummarizer;
  private readonly intervalMs: number;
  private readonly cooldownMs: number;
  private readonly maxToolSteps: number;
  private readonly systemPrompt: string;

  private timer: NodeJS.Timeout | undefined;
  private startedAt: number | undefined;
  private running = false;

  constructor(options: PulseOptions) {
    this.bus = options.bus;
    this.model = options.model;
    this.channel = options.channel;
    this.summarize = options.summarize ?? summarizeActivity;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.maxToolSteps = Math.max(0, Math.floor(options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS));
    this.systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.tools = new Map();
    this.toolDefinitions = [];

    for (const tool of options.tools ?? []) {
      if (this.tools.has(tool.name)) {
        throw new Error(`重复的工具名：${tool.name}`);
      }
      this.tools.set(tool.name, tool);
      this.toolDefinitions.push({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      });
    }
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

  /** 执行一次心跳检查；真正开口说话返回 true，跳过则返回 false。 */
  async runOnce(now = Date.now()): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const latestRuns = await this.bus.query({ type: PULSE_RAN, limit: 20, order: 'desc' });

      let lastCursorTs: number | undefined;
      for (const run of latestRuns) {
        const meta = readPulseData(run);
        if (!meta) continue;
        if (lastCursorTs === undefined || meta.cursorTs > lastCursorTs) {
          lastCursorTs = meta.cursorTs;
        }
        if (meta.spoke && now - run.ts < this.cooldownMs) return false;
      }

      const since = lastCursorTs !== undefined ? lastCursorTs + 1 : (this.startedAt ?? now);
      const candidates = await this.bus.query({
        since,
        order: 'asc',
      });
      const fresh = candidates.filter((event) => !isSelfEvent(event.type));
      if (fresh.length === 0) return false;

      const nextCursorTs = fresh[fresh.length - 1]!.ts;
      const summary = this.summarize(fresh, now);

      const messages: ChatMessage[] = [
        { role: 'system', content: this.systemPrompt },
        {
          role: 'user',
          content: `当前时间：${new Date(now).toLocaleString('zh-CN', { hour12: false })}\n本段活动统计：\n${JSON.stringify(summary)}`,
        },
      ];

      const reply = (await this.runModelLoop(messages)).trim();
      const skip = !reply || /^SKIP\b/i.test(reply);

      if (skip) {
        await this.bus.emit({
          type: PULSE_RAN,
          source: 'kero-pulse',
          ts: now,
          data: { spoke: false, cursorTs: nextCursorTs, checked: fresh.length },
        });
        return false;
      }

      await this.bus.emit({
        type: PULSE_RAN,
        source: 'kero-pulse',
        ts: now,
        data: { spoke: true, cursorTs: nextCursorTs, checked: fresh.length, text: reply },
      });
      await this.channel.send(reply);
      return true;
    } finally {
      this.running = false;
    }
  }

  private async runModelLoop(messages: ChatMessage[]): Promise<string> {
    const chatOptions =
      this.toolDefinitions.length > 0 ? { tools: this.toolDefinitions } : undefined;

    for (let step = 0; step < this.maxToolSteps; step++) {
      const result = await this.model.chat(messages, chatOptions);
      const calls = result.toolCalls;
      if (!calls || calls.length === 0) return result.content;

      messages.push({ role: 'assistant', content: result.content, toolCalls: calls });
      for (const call of calls) {
        const content = await this.executeToolCall(call);
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content });
      }
    }

    const final = await this.model.chat(messages);
    return final.content;
  }

  private async executeToolCall(call: ToolCall): Promise<string> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      const error = `未知工具：${call.name}`;
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-pulse',
        data: { name: call.name, args: call.args, ok: false, error },
      });
      return `错误：${error}`;
    }

    try {
      const output = await tool.execute(call.args);
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-pulse',
        data: { name: call.name, args: call.args, ok: true },
      });
      return output;
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-pulse',
        data: { name: call.name, args: call.args, ok: false, error },
      });
      return `错误：${error}`;
    }
  }
}
