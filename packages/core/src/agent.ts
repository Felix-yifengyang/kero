import type {
  Channel,
  ChatMessage,
  Decision,
  ModelProvider,
  Tool,
  ToolCall,
  ToolDefinition,
} from '@kero/shared';
import { ContextManager, DEFAULT_THREAD_ID } from './context.ts';
import type { EventBus } from './event-bus.ts';
import type { MemorySystem } from './memory/index.ts';

export type BeforeToolCallHook = (call: ToolCall, tool: Tool) => Promise<Decision> | Decision;

export interface AgentOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly systemPrompt?: string;
  /** 每轮动态读取的 Markdown 人格/规则文件路径，不存在则跳过 */
  readonly profileFiles?: readonly string[];
  readonly memory?: MemorySystem;
  /** 可选自定义上下文管理器（缺省由 Agent 按默认预算构造） */
  readonly context?: ContextManager;
  /** 可供模型调用的工具列表（core / extension 共用同一执行契约） */
  readonly tools?: readonly Tool[];
  /** 工具执行前拦截钩子（返回 allow / ask / deny，缺省直接放行） */
  readonly beforeToolCall?: BeforeToolCallHook;
  /** 单次回复最多允许几轮工具调用，防止死循环，默认 5 */
  readonly maxToolSteps?: number;
  /** 单次工具输出最大字符数，超出截断防止撑爆上下文，默认 8000 */
  readonly maxToolOutputChars?: number;
}

const DEFAULT_MAX_TOOL_STEPS = 5;
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 8_000;
const USER_SAID = 'user.said';
const AGENT_REPLIED = 'agent.replied';
const TOOL_CALLED = 'tool.called';

function truncateOutput(output: string, maxChars: number): string {
  if (output.length <= maxChars) return output;
  return `${output.slice(0, maxChars)}\n\n...（工具输出已截断，原长 ${output.length} 字符）`;
}

/** 极简 Agent：收输入 → 落库 → 上下文管理组装 → 调模型（按需循环调工具）→ 回复落库 → 异步记忆/压缩。 */
export class Agent {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly channel: Channel;
  private readonly context: ContextManager;
  private readonly memory: MemorySystem | undefined;
  private readonly tools: Map<string, Tool>;
  private readonly toolDefinitions: ToolDefinition[];
  private readonly beforeToolCall: BeforeToolCallHook | undefined;
  private readonly maxToolSteps: number;
  private readonly maxToolOutputChars: number;

  constructor(options: AgentOptions) {
    this.bus = options.bus;
    this.model = options.model;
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
    this.beforeToolCall = options.beforeToolCall;
    this.maxToolSteps = Math.max(0, Math.floor(options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS));
    this.maxToolOutputChars = Math.max(
      200,
      Math.floor(options.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS),
    );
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

  async handleMessage(
    text: string,
    source = 'user',
    threadId = DEFAULT_THREAD_ID,
  ): Promise<string> {
    const normalizedThreadId = threadId.trim() || DEFAULT_THREAD_ID;
    const threadField =
      normalizedThreadId === DEFAULT_THREAD_ID ? {} : { threadId: normalizedThreadId };

    const userEvent = await this.bus.emit({
      type: USER_SAID,
      source,
      data: { text, ...threadField },
    });

    const messages = await this.context.buildMessages(text, userEvent.id, normalizedThreadId);
    const reply = await this.runModelLoop(messages, userEvent.id);

    await this.bus.emit({
      type: AGENT_REPLIED,
      source: 'kero-agent',
      data: { text: reply, ...threadField },
      cause: userEvent.id,
    });
    await this.channel.send(reply);

    if (this.memory) {
      void this.memory.processMessage(text, userEvent.id).catch((err: unknown) => {
        console.error('[kero-memory]', err instanceof Error ? err.message : String(err));
      });
    }
    void this.context.maybeCompact(normalizedThreadId).catch((err: unknown) => {
      console.error('[kero-context]', err instanceof Error ? err.message : String(err));
    });

    return reply;
  }

  private async runModelLoop(messages: ChatMessage[], causeId: string): Promise<string> {
    const chatOptions =
      this.toolDefinitions.length > 0 ? { tools: this.toolDefinitions } : undefined;

    for (let step = 0; step < this.maxToolSteps; step++) {
      const result = await this.model.chat(messages, chatOptions);
      const calls = result.toolCalls;
      if (!calls || calls.length === 0) {
        return result.content;
      }

      messages.push({
        role: 'assistant',
        content: result.content,
        toolCalls: calls,
      });

      for (const call of calls) {
        const rawOutput = await this.executeToolCall(call, causeId);
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: truncateOutput(rawOutput, this.maxToolOutputChars),
        });
      }
    }

    // 达到最大工具步数后，不带工具做一次收尾总结，确保给用户人话回复。
    const final = await this.model.chat(messages);
    return final.content;
  }

  private async executeToolCall(call: ToolCall, causeId: string): Promise<string> {
    const tool = this.tools.get(call.name);
    if (!tool) {
      const error = `未知工具：${call.name}`;
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-agent',
        data: { name: call.name, args: call.args, ok: false, error },
        cause: causeId,
      });
      return `错误：${error}`;
    }

    if (this.beforeToolCall) {
      const decision = await this.beforeToolCall(call, tool);
      if (decision !== 'allow') {
        const error =
          decision === 'ask' ? `工具 ${call.name} 需要用户确认` : `工具 ${call.name} 被拒绝执行`;
        await this.bus.emit({
          type: TOOL_CALLED,
          source: 'kero-agent',
          data: { name: call.name, kind: tool.kind, args: call.args, ok: false, decision, error },
          cause: causeId,
        });
        return `错误：${error}`;
      }
    }

    try {
      const output = await tool.execute(call.args);
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-agent',
        data: { name: call.name, kind: tool.kind, args: call.args, ok: true },
        cause: causeId,
      });
      return output;
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      await this.bus.emit({
        type: TOOL_CALLED,
        source: 'kero-agent',
        data: { name: call.name, kind: tool.kind, args: call.args, ok: false, error },
        cause: causeId,
      });
      return `错误：${error}`;
    }
  }
}
