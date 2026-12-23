import type { ChatMessage, Decision, ModelProvider, Tool, ToolCall, ToolDefinition } from '@kero/shared';
import type { EventBus } from '../event-bus.ts';

export type BeforeToolCallHook = (call: ToolCall, tool: Tool) => Promise<Decision> | Decision;

export interface ToolStatusInfo {
  readonly name: string;
  readonly kind: Tool['kind'];
  readonly status: 'start' | 'done' | 'error';
}

export interface RunHooks {
  readonly onDelta?: (delta: string) => void;
  readonly onToolStatus?: (info: ToolStatusInfo) => void;
}

export interface ToolRunnerOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly source: string;
  readonly tools?: readonly Tool[];
  readonly maxToolSteps?: number;
  readonly maxToolOutputChars?: number;
  readonly beforeToolCall?: BeforeToolCallHook;
}

const TOOL_CALLED = 'tool.called';

function truncateOutput(output: string, maxChars: number | undefined): string {
  if (!maxChars || output.length <= maxChars) return output;
  return `${output.slice(0, maxChars)}\n\n...（工具输出已截断，原长 ${output.length} 字符）`;
}

/** 共享工具调用循环（Agent 与 Pulse 共用）。 */
export class ToolRunner {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly source: string;
  private readonly tools = new Map<string, Tool>();
  private readonly definitions: ToolDefinition[] = [];
  private readonly maxSteps: number;
  private readonly maxOutputChars: number | undefined;
  private readonly beforeToolCall: BeforeToolCallHook | undefined;

  constructor(options: ToolRunnerOptions) {
    this.bus = options.bus;
    this.model = options.model;
    this.source = options.source;
    this.maxSteps = Math.max(0, Math.floor(options.maxToolSteps ?? 5));
    this.maxOutputChars = options.maxToolOutputChars;
    this.beforeToolCall = options.beforeToolCall;

    for (const tool of options.tools ?? []) {
      if (this.tools.has(tool.name)) throw new Error(`重复的工具名：${tool.name}`);
      this.tools.set(tool.name, tool);
      this.definitions.push({ name: tool.name, description: tool.description, parameters: tool.parameters });
    }
  }

  async run(messages: ChatMessage[], cause?: string, hooks?: RunHooks): Promise<string> {
    const chatOptions = this.definitions.length > 0 ? { tools: this.definitions } : undefined;
    const callModel = (opts?: { tools: ToolDefinition[] }) =>
      hooks?.onDelta && this.model.stream
        ? this.model.stream(messages, opts, hooks.onDelta)
        : this.model.chat(messages, opts);

    for (let step = 0; step < this.maxSteps; step++) {
      const result = await callModel(chatOptions);
      if (!result.toolCalls?.length) return result.content;

      messages.push({ role: 'assistant', content: result.content, toolCalls: result.toolCalls });
      for (const call of result.toolCalls) {
        const out = await this.exec(call, cause, hooks?.onToolStatus);
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: truncateOutput(out, this.maxOutputChars) });
      }
    }
    return (await callModel()).content;
  }

  private async exec(call: ToolCall, cause?: string, onToolStatus?: (info: ToolStatusInfo) => void): Promise<string> {
    const tool = this.tools.get(call.name);
    const base = { source: this.source, type: TOOL_CALLED, ...(cause ? { cause } : {}) };
    if (!tool) {
      const error = `未知工具：${call.name}`;
      await this.bus.emit({ ...base, data: { name: call.name, args: call.args, ok: false, error } });
      return `错误：${error}`;
    }

    if (this.beforeToolCall) {
      const decision = await this.beforeToolCall(call, tool);
      if (decision !== 'allow') {
        const error = decision === 'ask' ? `工具 ${call.name} 需要用户确认` : `工具 ${call.name} 被拒绝执行`;
        await this.bus.emit({ ...base, data: { name: call.name, kind: tool.kind, args: call.args, ok: false, decision, error } });
        return `错误：${error}`;
      }
    }

    onToolStatus?.({ name: call.name, kind: tool.kind, status: 'start' });
    try {
      const output = await tool.execute(call.args);
      await this.bus.emit({ ...base, data: { name: call.name, kind: tool.kind, args: call.args, ok: true } });
      onToolStatus?.({ name: call.name, kind: tool.kind, status: 'done' });
      return output;
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : String(err);
      await this.bus.emit({ ...base, data: { name: call.name, kind: tool.kind, args: call.args, ok: false, error } });
      onToolStatus?.({ name: call.name, kind: tool.kind, status: 'error' });
      return `错误：${error}`;
    }
  }
}
