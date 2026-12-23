import type { ChatMessage, ChatOptions, ChatResult, ModelProvider, ToolCall } from '@kero/shared';

export interface DeepSeekOptions {
  readonly apiKey: string;
  readonly model: string;
  readonly baseUrl: string;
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
  const model = options.model;
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? 60_000;

  const request = (messages: readonly ChatMessage[], chatOptions: ChatOptions, stream: boolean) => {
    const tools = chatOptions.tools?.length
      ? chatOptions.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
      : undefined;
    return fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey}` },
      body: JSON.stringify({
        model,
        messages: messages.map(toWireMessage),
        temperature: chatOptions.temperature,
        max_tokens: chatOptions.maxTokens,
        response_format: chatOptions.json ? { type: 'json_object' } : undefined,
        tools,
        ...(stream ? { stream: true } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  return {
    name: `deepseek/${model}`,
    async chat(messages: readonly ChatMessage[], chatOptions: ChatOptions = {}): Promise<ChatResult> {
      const res = await request(messages, chatOptions, false);
      if (!res.ok) throw new Error(`DeepSeek 请求失败 (${res.status}): ${await res.text()}`);
      return readChatResult(await res.json());
    },

    async stream(
      messages: readonly ChatMessage[],
      chatOptions: ChatOptions = {},
      onDelta: (delta: string) => void,
    ): Promise<ChatResult> {
      const res = await request(messages, chatOptions, true);
      if (!res.ok || !res.body) throw new Error(`DeepSeek 流式请求失败 (${res.status}): ${await res.text().catch(() => '')}`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let content = '';
      const callMap = new Map<number, { id: string; name: string; argsText: string }>();

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          const chunk = JSON.parse(payload) as {
            choices?: Array<{
              delta?: {
                content?: unknown;
                tool_calls?: Array<{
                  index?: unknown;
                  id?: unknown;
                  function?: { name?: unknown; arguments?: unknown };
                }>;
              };
            }>;
          };
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;

          if (typeof delta.content === 'string' && delta.content) {
            content += delta.content;
            onDelta(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0;
              const prev = callMap.get(idx) ?? { id: '', name: '', argsText: '' };
              callMap.set(idx, {
                id: typeof tc.id === 'string' && tc.id ? tc.id : prev.id,
                name: typeof tc.function?.name === 'string' && tc.function.name ? tc.function.name : prev.name,
                argsText: prev.argsText + (typeof tc.function?.arguments === 'string' ? tc.function.arguments : ''),
              });
            }
          }
        }
      }

      if (callMap.size === 0) return { content };
      const toolCalls: ToolCall[] = Array.from(callMap.entries())
        .sort(([a], [b]) => a - b)
        .map(([, entry]) => {
          if (!entry.id || !entry.name) throw new Error('DeepSeek 流式 tool_call 结构无效');
          const text = entry.argsText.trim();
          const args: unknown = text ? JSON.parse(text) : {};
          if (typeof args !== 'object' || args === null || Array.isArray(args)) {
            throw new Error(`DeepSeek 流式工具参数不是 JSON 对象（${entry.name}）`);
          }
          return { id: entry.id, name: entry.name, args: args as Record<string, unknown> };
        });
      return { content, toolCalls };
    },
  };
}
