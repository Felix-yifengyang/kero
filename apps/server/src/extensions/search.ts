import type { Tool } from '@kero/shared';
import { readRequiredString } from '../tools/path-guard.ts';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 12_000;

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\r?\n\s*\r?\n+/g, '\n\n')
    .trim();
}

async function fetchUrlText(rawUrl: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`网址格式无效：${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http/https 网址，收到：${parsed.protocol}`);
  }

  const response = await fetch(parsed, {
    headers: { 'User-Agent': 'Kero/0.1' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`抓取失败 (${response.status} ${response.statusText})`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const sliced =
    buffer.length > MAX_RESPONSE_BYTES ? buffer.subarray(0, MAX_RESPONSE_BYTES) : buffer;
  const raw = sliced.toString('utf8');
  const contentType = response.headers.get('content-type') ?? '';
  const text = contentType.includes('html') ? stripHtml(raw) : raw.trim();

  if (text.length > MAX_TEXT_CHARS) {
    return `${text.slice(0, MAX_TEXT_CHARS)}\n\n...（正文已截断，共 ${text.length} 字符）`;
  }
  return text || '（页面没有可提取的文本内容）';
}

/** 扩展工具 `search`：读取指定 http(s) 网址正文（关键词搜索待接入搜索服务）。 */
export function createSearchTool(): Tool {
  return {
    name: 'search',
    kind: 'extension',
    description:
      '抓取指定 http(s) 网址的正文内容。当前暂未接入关键词搜索服务，传入非网址关键词会提示不支持。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '要读取的完整 http:// 或 https:// 网址',
        },
      },
      required: ['query'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const query = readRequiredString(args, 'query').trim();
      if (!/^https?:\/\//i.test(query)) {
        return '错误：当前暂未配置关键词搜索服务，请直接传入完整的 http:// 或 https:// 网址来读取内容。';
      }
      return fetchUrlText(query);
    },
  };
}
