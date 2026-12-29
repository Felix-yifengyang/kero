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

export interface SearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface SearchProvider {
  readonly name: string;
  search(query: string, limit: number): Promise<readonly SearchHit[]>;
}

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

function readLimit(args: Record<string, unknown>): number {
  const raw = args['limit'];
  if (raw === undefined || raw === null) return DEFAULT_LIMIT;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error('参数 limit 必须是数字');
  }
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(raw)));
}

function formatHits(hits: readonly SearchHit[]): string {
  if (hits.length === 0) return '（未找到相关搜索结果）';
  const text = hits
    .map((hit, idx) => `${idx + 1}. ${hit.title}${hit.publishedAt ? ` (${hit.publishedAt})` : ''}\n${hit.url}${hit.snippet ? `\n${hit.snippet}` : ''}`)
    .join('\n\n');
  return text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS)}\n\n...（结果已截断，共 ${text.length} 字符）`
    : text;
}

/** 扩展工具 `search`：支持读取 http(s) 网址正文，传入 SearchProvider 时支持关键词搜索。 */
export function createSearchTool(provider?: SearchProvider): Tool {
  return {
    name: 'search',
    kind: 'extension',
    description: provider
      ? '联网搜索关键词并返回结果摘要与链接，或直接抓取指定 http(s) 网址的正文内容。'
      : '抓取指定 http(s) 网址的正文内容。当前暂未接入关键词搜索服务，传入非网址关键词会提示不支持。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: provider
            ? '要搜索的关键词，或要读取的完整 http:// / https:// 网址'
            : '要读取的完整 http:// 或 https:// 网址',
        },
        limit: {
          type: 'number',
          description: '可选：关键词搜索返回条数（默认 5，范围 1–10）',
        },
      },
      required: ['query'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const query = readRequiredString(args, 'query').trim();
      if (/^https?:\/\//i.test(query)) {
        return fetchUrlText(query);
      }
      if (!provider) {
        return '错误：当前暂未配置关键词搜索服务，请直接传入完整的 http:// 或 https:// 网址来读取内容。';
      }
      const limit = readLimit(args);
      const hits = await provider.search(query, limit);
      return formatHits(hits);
    },
  };
}
