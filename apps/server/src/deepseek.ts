import type { ChatMessage, ChatOptions, ChatResult, ModelProvider, ToolCall } from '@kero/shared';

export interface DeepSeekOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

function toWireMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content || null,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args) },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

function parseToolCalls(raw: unknown): ToolCall[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) throw new Error('DeepSeek 返回格式异常：tool_calls 不是数组');
  if (!raw.length) return undefined;

  return raw.map((item) => {
    const rec = item as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const { id, function: fn } = rec ?? {};
    if (typeof id !== 'string' || !id || typeof fn?.name !== 'string' || !fn.name || typeof fn.arguments !== 'string') {
      throw new Error('DeepSeek 返回格式异常：tool_call 结构无效');
    }
    const text = fn.arguments.trim();
    const args: unknown = text ? JSON.parse(text) : {};
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new Error(`DeepSeek 返回的工具参数不是 JSON 对象（${fn.name}）`);
    }
    return { id, name: fn.name, args: args as Record<string, unknown> };
  });
}

function readChatResult(body: unknown): ChatResult {
  const choices = (body as { choices?: unknown })?.choices;
  if (!Array.isArray(choices) || !choices.length) throw new Error('DeepSeek 返回格式异常：choices 为空');
  const message = (choices[0] as { message?: Record<string, unknown> })?.message;
  if (typeof message !== 'object' || message === null) throw new Error('DeepSeek 返回格式异常：缺少 message');

  const rawContent = message['content'];
  const content = typeof rawContent === 'string' ? rawContent : '';
  const toolCalls = parseToolCalls(message['tool_calls']);
  if (!toolCalls && typeof rawContent !== 'string') {
    throw new Error('DeepSeek 返回格式异常：既没有 content 也没有 tool_calls');
  }
  return toolCalls ? { content, toolCalls } : { content };
}

/** 用原生 fetch 实现 DeepSeek 模型插件，不引入厂商 SDK。 */
export function createDeepSeekModel(options: DeepSeekOptions): ModelProvider {
  const model = options.model ?? 'deepseek-chat';
  const baseUrl = (options.baseUrl ?? 'https://api.deepseek.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? 60_000;

  return {
    name: `deepseek/${model}`,
    async chat(messages: readonly ChatMessage[], chatOptions: ChatOptions = {}): Promise<ChatResult> {
      const tools = chatOptions.tools?.length
        ? chatOptions.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
        : undefined;

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          model,
          messages: messages.map(toWireMessage),
          temperature: chatOptions.temperature,
          max_tokens: chatOptions.maxTokens,
          response_format: chatOptions.json ? { type: 'json_object' } : undefined,
          tools,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) throw new Error(`DeepSeek 请求失败 (${res.status}): ${await res.text()}`);
      return readChatResult(await res.json());
    },
  };
}
