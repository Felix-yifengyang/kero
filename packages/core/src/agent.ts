import { readFile } from 'node:fs/promises';
import type {
  Channel,
  ChatMessage,
  Decision,
  KeroEvent,
  ModelProvider,
  Tool,
  ToolCall,
  ToolDefinition,
} from '@kero/shared';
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
  /** 最多带入最近多少条历史对话（不含当前这句），默认 20 */
  readonly historyLimit?: number;
  /** 可供模型调用的工具列表（core / extension 共用同一执行契约） */
  readonly tools?: readonly Tool[];
  /** 工具执行前拦截钩子（返回 allow / ask / deny，缺省直接放行） */
  readonly beforeToolCall?: BeforeToolCallHook;
  /** 单次回复最多允许几轮工具调用，防止死循环，默认 5 */
  readonly maxToolSteps?: number;
}

const DEFAULT_HISTORY_LIMIT = 20;
const DEFAULT_MAX_TOOL_STEPS = 5;
const USER_SAID = 'user.said';
const AGENT_REPLIED = 'agent.replied';
const TOOL_CALLED = 'tool.called';

function extractText(event: KeroEvent): string | undefined {
  if (typeof event.data !== 'object' || event.data === null || !('text' in event.data)) {
    return undefined;
  }
  const text = (event.data as { text: unknown }).text;
  return typeof text === 'string' ? text : undefined;
}

/** 极简 Agent：收输入 → 落库 → 查历史 → 调模型（按需循环调工具）→ 回复并落库。 */
export class Agent {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly channel: Channel;
  private readonly systemPrompt: string | undefined;
  private readonly profileFiles: readonly string[];
  private readonly memory: MemorySystem | undefined;
  private readonly historyLimit: number;
  private readonly tools: Map<string, Tool>;
  private readonly toolDefinitions: ToolDefinition[];
  private readonly beforeToolCall: BeforeToolCallHook | undefined;
  private readonly maxToolSteps: number;

  constructor(options: AgentOptions) {
    this.bus = options.bus;
    this.model = options.model;
    this.channel = options.channel;
    this.systemPrompt = options.systemPrompt;
    this.profileFiles = options.profileFiles ?? [];
    this.memory = options.memory;
    this.historyLimit = Math.max(0, Math.floor(options.historyLimit ?? DEFAULT_HISTORY_LIMIT));
    this.beforeToolCall = options.beforeToolCall;
    this.maxToolSteps = Math.max(0, Math.floor(options.maxToolSteps ?? DEFAULT_MAX_TOOL_STEPS));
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

  async handleMessage(text: string, source = 'user'): Promise<string> {
    const userEvent = await this.bus.emit({
      type: USER_SAID,
      source,
      data: { text },
    });

    const [history, profileBlocks, memoryBlock] = await Promise.all([
      this.loadHistory(userEvent.id),
      this.loadProfileBlocks(),
      this.memory ? this.memory.retrieve(text) : Promise.resolve(''),
    ]);
    const messages: ChatMessage[] = [];
    const systemParts: string[] = [...profileBlocks];
    if (this.systemPrompt) systemParts.push(this.systemPrompt);
    if (memoryBlock) systemParts.push(memoryBlock);
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') });
    }
    messages.push(...history, { role: 'user', content: text });

    const reply = await this.runModelLoop(messages, userEvent.id);

    await this.bus.emit({
      type: AGENT_REPLIED,
      source: 'kero-agent',
      data: { text: reply },
      cause: userEvent.id,
    });
    await this.channel.send(reply);

    if (this.memory) {
      void this.memory.processMessage(text, userEvent.id).catch((err: unknown) => {
        console.error('[kero-memory]', err instanceof Error ? err.message : String(err));
      });
    }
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
        const content = await this.executeToolCall(call, causeId);
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content,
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
        const error = decision === 'ask' ? `工具 ${call.name} 需要用户确认` : `工具 ${call.name} 被拒绝执行`;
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

  private async loadProfileBlocks(): Promise<string[]> {
    if (this.profileFiles.length === 0) return [];
    const blocks: string[] = [];
    for (const filePath of this.profileFiles) {
      try {
        const text = (await readFile(filePath, 'utf8')).trim();
        if (text) blocks.push(text);
      } catch (err: unknown) {
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: unknown }).code === 'ENOENT'
        ) {
          continue;
        }
        throw err;
      }
    }
    return blocks;
  }

  private async loadHistory(excludeId: string): Promise<ChatMessage[]> {
    if (this.historyLimit === 0) return [];

    // 分别按倒序取最近的 user.said 与 agent.replied，避免被其他大量事件挤掉对话历史
    const queryLimit = this.historyLimit + 1;
    const [userEvents, agentEvents] = await Promise.all([
      this.bus.query({ type: USER_SAID, order: 'desc', limit: queryLimit }),
      this.bus.query({ type: AGENT_REPLIED, order: 'desc', limit: queryLimit }),
    ]);

    const merged = [...userEvents, ...agentEvents]
      .filter((event) => event.id !== excludeId)
      .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
      .slice(-this.historyLimit);

    const messages: ChatMessage[] = [];
    for (const event of merged) {
      const content = extractText(event);
      if (content === undefined) continue;
      messages.push({
        role: event.type === USER_SAID ? 'user' : 'assistant',
        content,
      });
    }
    return messages;
  }
}
