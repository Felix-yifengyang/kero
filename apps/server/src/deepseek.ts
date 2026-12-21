import type {
  ChatMessage,
  ChatOptions,
  ChatResult,
  ModelProvider,
  ToolCall,
} from '@kero/shared';

export interface DeepSeekOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    return {
      role: 'tool',
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: {
          name: call.name,
          arguments: JSON.stringify(call.args),
        },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function parseToolArgs(raw: unknown, toolName: string): Record<string, unknown> {
  if (typeof raw !== 'string') {
    throw new Error(`DeepSeek 返回的工具参数不是字符串（${toolName}）`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error(`DeepSeek 返回的工具参数不是合法 JSON（${toolName}）: ${trimmed}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`DeepSeek 返回的工具参数不是 JSON 对象（${toolName}）`);
  }
  return parsed as Record<string, unknown>;
}

function parseToolCalls(raw: unknown): ToolCall[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('DeepSeek 返回格式异常：tool_calls 不是数组');
  }
  if (raw.length === 0) return undefined;

  const calls: ToolCall[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      throw new Error('DeepSeek 返回格式异常：tool_calls 元素无效');
    }
    const record = item as Record<string, unknown>;
    const id = record['id'];
    const fn = record['function'];
    if (typeof id !== 'string' || !id) {
      throw new Error('DeepSeek 返回格式异常：tool_call 缺少 id');
    }
    if (typeof fn !== 'object' || fn === null) {
      throw new Error('DeepSeek 返回格式异常：tool_call 缺少 function');
    }
    const fnRecord = fn as Record<string, unknown>;
    const name = fnRecord['name'];
    if (typeof name !== 'string' || !name) {
      throw new Error('DeepSeek 返回格式异常：tool_call 缺少 name');
    }
    calls.push({
      id,
      name,
      args: parseToolArgs(fnRecord['arguments'], name),
    });
  }
  return calls;
}

function readChatResult(body: unknown): ChatResult {
  if (typeof body !== 'object' || body === null || !('choices' in body)) {
    throw new Error('DeepSeek 返回格式异常：缺少 choices');
  }
  const choices = (body as { choices: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('DeepSeek 返回格式异常：choices 为空');
  }
  const first: unknown = choices[0];
  if (typeof first !== 'object' || first === null || !('message' in first)) {
    throw new Error('DeepSeek 返回格式异常：缺少 message');
  }
  const message = (first as { message: unknown }).message;
  if (typeof message !== 'object' || message === null) {
    throw new Error('DeepSeek 返回格式异常：message 无效');
  }

  const msgRecord = message as Record<string, unknown>;
  const rawContent = msgRecord['content'];
  const content = typeof rawContent === 'string' ? rawContent : '';
  const toolCalls = parseToolCalls(msgRecord['tool_calls']);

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
      const tools =
        chatOptions.tools && chatOptions.tools.length > 0
          ? chatOptions.tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            }))
          : undefined;

      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`,
        },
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

      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`DeepSeek 请求失败 (${response.status}): ${detail}`);
      }

      const body: unknown = await response.json();
      return readChatResult(body);
    },
  };
}
