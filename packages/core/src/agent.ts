import type { Channel, ChatMessage, KeroEvent, ModelProvider } from '@kero/shared';
import type { EventBus } from './event-bus.ts';

export interface AgentOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly systemPrompt?: string;
  /** 最多带入最近多少条历史对话（不含当前这句），默认 20 */
  readonly historyLimit?: number;
}

const DEFAULT_HISTORY_LIMIT = 20;
const USER_SAID = 'user.said';
const AGENT_REPLIED = 'agent.replied';

function extractText(event: KeroEvent): string | undefined {
  if (typeof event.data !== 'object' || event.data === null || !('text' in event.data)) {
    return undefined;
  }
  const text = (event.data as { text: unknown }).text;
  return typeof text === 'string' ? text : undefined;
}

/** 极简 Agent：收输入 → 落库 → 查最近对话 → 调模型 → 回复并落库。 */
export class Agent {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly channel: Channel;
  private readonly systemPrompt: string | undefined;
  private readonly historyLimit: number;

  constructor(options: AgentOptions) {
    this.bus = options.bus;
    this.model = options.model;
    this.channel = options.channel;
    this.systemPrompt = options.systemPrompt;
    this.historyLimit = Math.max(0, Math.floor(options.historyLimit ?? DEFAULT_HISTORY_LIMIT));
  }

  async handleMessage(text: string, source = 'user'): Promise<string> {
    const userEvent = await this.bus.emit({
      type: USER_SAID,
      source,
      data: { text },
    });

    const history = await this.loadHistory(userEvent.id);
    const messages: ChatMessage[] = [];
    if (this.systemPrompt) {
      messages.push({ role: 'system', content: this.systemPrompt });
    }
    messages.push(...history, { role: 'user', content: text });

    const reply = await this.model.chat(messages);

    await this.bus.emit({
      type: AGENT_REPLIED,
      source: 'kero-agent',
      data: { text: reply },
      cause: userEvent.id,
    });
    await this.channel.send(reply);
    return reply;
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
