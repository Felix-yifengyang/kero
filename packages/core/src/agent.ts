import type { Channel, ModelProvider, Tool } from '@kero/shared';
import { ContextManager, DEFAULT_THREAD_ID } from './context.ts';
import type { EventBus } from './event-bus.ts';
import type { MemorySystem } from './memory/index.ts';
import { ToolRunner, type BeforeToolCallHook, type RunHooks } from './utils/tool-loop.ts';

export type { BeforeToolCallHook, RunHooks };

export interface AgentOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly systemPrompt?: string;
  readonly profileFiles?: readonly string[];
  readonly memory?: MemorySystem;
  readonly context?: ContextManager;
  readonly tools?: readonly Tool[];
  readonly beforeToolCall?: BeforeToolCallHook;
  readonly maxToolSteps?: number;
  readonly maxToolOutputChars?: number;
}

/** 极简 Agent：收输入 → 落库 → 组装上下文 → 跑工具循环 → 回复落库 → 异步记忆/压缩。 */
export class Agent {
  private readonly bus: EventBus;
  private readonly channel: Channel;
  private readonly context: ContextManager;
  private readonly memory: MemorySystem | undefined;
  private readonly runner: ToolRunner;

  constructor(options: AgentOptions) {
    this.bus = options.bus;
    this.channel = options.channel;
    this.memory = options.memory;
    this.context =
      options.context ??
      new ContextManager({
        bus: options.bus,
        model: options.model,
        ...(options.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
        ...(options.profileFiles !== undefined ? { profileFiles: options.profileFiles } : {}),
        ...(options.memory !== undefined ? { memory: options.memory } : {}),
      });
    this.runner = new ToolRunner({
      bus: options.bus,
      model: options.model,
      source: 'kero-agent',
      ...(options.tools ? { tools: options.tools } : {}),
      ...(options.maxToolSteps !== undefined ? { maxToolSteps: options.maxToolSteps } : {}),
      maxToolOutputChars: options.maxToolOutputChars ?? 8_000,
      ...(options.beforeToolCall ? { beforeToolCall: options.beforeToolCall } : {}),
    });
  }

  async handleMessage(
    text: string,
    source = 'user',
    threadId = DEFAULT_THREAD_ID,
    hooks?: RunHooks,
  ): Promise<string> {
    const tid = threadId.trim() || DEFAULT_THREAD_ID;
    const threadField = tid === DEFAULT_THREAD_ID ? {} : { threadId: tid };
    const userEvent = await this.bus.emit({ type: 'user.said', source, data: { text, ...threadField } });

    const messages = await this.context.buildMessages(text, userEvent.id, tid);
    const reply = await this.runner.run(messages, userEvent.id, hooks);

    await this.bus.emit({ type: 'agent.replied', source: 'kero-agent', data: { text: reply, ...threadField }, cause: userEvent.id });
    await this.channel.send(reply);

    if (this.memory) {
      void this.memory.processMessage(text, userEvent.id).catch((err: unknown) => {
        console.error('[kero-memory]', err instanceof Error ? err.message : String(err));
      });
    }
    void this.context.maybeCompact(tid).catch((err: unknown) => {
      console.error('[kero-context]', err instanceof Error ? err.message : String(err));
    });
    return reply;
  }
}
