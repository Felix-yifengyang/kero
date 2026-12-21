import type { ChatMessage, ChatOptions, ModelProvider } from '@kero/shared';

export interface DeepSeekOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
}

function readReplyContent(body: unknown): string {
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
  if (typeof message !== 'object' || message === null || !('content' in message)) {
    throw new Error('DeepSeek 返回格式异常：缺少 content');
  }
  const content = (message as { content: unknown }).content;
  if (typeof content !== 'string') {
    throw new Error('DeepSeek 返回格式异常：content 不是字符串');
  }
  return content;
}

/** 用原生 fetch 实现 DeepSeek 模型插件，不引入厂商 SDK。 */
export function createDeepSeekModel(options: DeepSeekOptions): ModelProvider {
  const model = options.model ?? 'deepseek-chat';
  const baseUrl = (options.baseUrl ?? 'https://api.deepseek.com').replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? 60_000;

  return {
    name: `deepseek/${model}`,
    async chat(messages: readonly ChatMessage[], chatOptions: ChatOptions = {}): Promise<string> {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: chatOptions.temperature,
          max_tokens: chatOptions.maxTokens,
          response_format: chatOptions.json ? { type: 'json_object' } : undefined,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`DeepSeek 请求失败 (${response.status}): ${detail}`);
      }

      const body: unknown = await response.json();
      return readReplyContent(body);
    },
  };
}
