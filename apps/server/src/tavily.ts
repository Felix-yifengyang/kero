import type { SearchHit, SearchProvider } from './extensions/search.ts';

export interface TavilySearchOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_SNIPPET_CHARS = 500;

/** 对接 Tavily Search API（原生 fetch，不引入 SDK）。 */
export function createTavilySearch(options: TavilySearchOptions): SearchProvider {
  const endpoint = `${options.baseUrl.replace(/\/$/, '')}/search`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    name: 'tavily',
    async search(query: string, limit: number): Promise<SearchHit[]> {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({
          query,
          max_results: limit,
          search_depth: 'basic',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`Tavily HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
      }

      const body = (await res.json()) as { results?: unknown };
      if (!Array.isArray(body.results)) return [];

      const hits: SearchHit[] = [];
      for (const item of body.results) {
        if (typeof item !== 'object' || item === null) continue;
        const r = item as Record<string, unknown>;
        const title = typeof r['title'] === 'string' ? r['title'].trim() : '';
        const url = typeof r['url'] === 'string' ? r['url'].trim() : '';
        const rawSnippet = typeof r['content'] === 'string' ? r['content'].trim() : '';
        if (!url) continue;
        const snippet =
          rawSnippet.length > MAX_SNIPPET_CHARS
            ? `${rawSnippet.slice(0, MAX_SNIPPET_CHARS)}...`
            : rawSnippet;
        hits.push({ title: title || url, url, snippet });
      }
      return hits;
    },
  };
}
