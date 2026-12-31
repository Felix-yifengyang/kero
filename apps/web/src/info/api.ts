import type { KeroApi } from '@kero/client';

export type InfoBriefingKind = 'scheduled' | 'breaking';
export type InfoBriefingTrack = 'interest' | 'breaking';
export type InfoInteractionAction = 'opened' | 'saved' | 'dismissed' | 'asked';
export interface InfoBriefingEntry {
  readonly storyId: string; readonly storyKey: string; readonly topic?: string; readonly track?: InfoBriefingTrack; readonly title: string; readonly summary: string; readonly reason: string;
  readonly tags: readonly string[]; readonly urls: readonly string[]; readonly sources: readonly string[]; readonly imageUrl?: string; readonly avgScore: number; readonly heat: number; readonly publishedAt: number;
}
export interface InfoBriefingStats {
  readonly inputCount: number; readonly prefilteredCount: number; readonly scoredCount: number; readonly passedCount: number;
  readonly clusterCount: number; readonly publishedCount: number;
}
export interface InfoBriefingItem { readonly id: string; readonly kind?: InfoBriefingKind; readonly generatedAt: number; readonly entries: readonly InfoBriefingEntry[]; readonly markdown: string; readonly stats: InfoBriefingStats }
export interface InfoFacetCount { readonly name: string; readonly count: number }
export interface InfoItemsQuery { readonly limit?: number; readonly cursor?: string; readonly topic?: string; readonly source?: string; readonly q?: string }
export interface InfoItemsPage {
  readonly items: readonly InfoBriefingEntry[];
  readonly hasMore: boolean;
  readonly nextCursor?: string;
  readonly activeTopic: string;
  readonly topics: readonly InfoFacetCount[];
  readonly sources: readonly InfoFacetCount[];
}
export interface InfoInteractionInput { readonly action: InfoInteractionAction; readonly title: string; readonly url?: string; readonly storyKey?: string; readonly tags?: readonly string[]; readonly note?: string }
export interface InfoSourceFetchError { readonly sourceId: string; readonly sourceName: string; readonly error: string }
export interface InfoRunResult {
  readonly ok: boolean; readonly acted: boolean;
  readonly ingest: { readonly fetched: number; readonly totalFetched: number; readonly dedupedCount: number; readonly errors: readonly InfoSourceFetchError[] };
  readonly briefing?: InfoBriefingItem;
}

export const isInfoBriefing = (v: unknown): v is InfoBriefingItem =>
  typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>)['id'] === 'string' && Array.isArray((v as Record<string, unknown>)['entries']);

export function createInfoApi(api: KeroApi) {
  return {
    fetchItems: async (query: InfoItemsQuery = {}): Promise<InfoItemsPage> => {
      const p = new URLSearchParams();
      if (query.limit) p.set('limit', String(Math.max(1, Math.floor(query.limit))));
      if (query.cursor) p.set('cursor', query.cursor);
      if (query.topic) p.set('topic', query.topic);
      if (query.source) p.set('source', query.source);
      if (query.q?.trim()) p.set('q', query.q.trim());
      return api.request<InfoItemsPage>(`/info/items?${p.toString()}`);
    },
    fetchBriefings: async (limit = 20): Promise<readonly InfoBriefingItem[]> => {
      const b = await api.request<{ briefings?: unknown }>(`/info/briefings?limit=${Math.max(1, Math.floor(limit))}`);
      return Array.isArray(b.briefings) ? b.briefings.filter(isInfoBriefing) : [];
    },
    run: async (): Promise<InfoRunResult> => api.request<InfoRunResult>('/info/run', { method: 'POST', timeoutMs: 120_000 }),
    sendInteraction: async (input: InfoInteractionInput): Promise<void> => {
      await api.request('/info/interact', { method: 'POST', body: JSON.stringify(input), timeoutMs: 5_000 });
    },
  };
}

export type InfoApi = ReturnType<typeof createInfoApi>;
