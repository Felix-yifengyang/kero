import type { KeroApi } from '@kero/client';

export type InfoSourceKind = 'rss' | 'hn' | 'github-releases' | 'json';
export type InfoSourceConfig =
  | { readonly kind: 'rss'; readonly id: string; readonly name: string; readonly url: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'hn'; readonly id: string; readonly name: string; readonly feed?: 'top' | 'new' | 'best'; readonly apiBase?: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'github-releases'; readonly id: string; readonly name: string; readonly repo: string; readonly apiBase?: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'json'; readonly id: string; readonly name: string; readonly url: string; readonly itemsPath?: string; readonly limit?: number; readonly enabled?: boolean };

export type InfoBriefingKind = 'scheduled' | 'breaking';
export type InfoBriefingTrack = 'interest' | 'global' | 'breaking';
export type InfoInteractionAction = 'opened' | 'saved' | 'dismissed' | 'asked';
export interface InfoTagItem { readonly name: string; readonly enabled: boolean }
export interface InfoProfileData { readonly tags: readonly InfoTagItem[]; readonly blocked: readonly string[]; readonly notes: string; readonly raw: string }
export type InfoProfileSaveInput = { readonly raw: string } | { readonly tags: readonly InfoTagItem[]; readonly blocked: readonly string[]; readonly notes: string };
export interface InfoBriefingEntry {
  readonly storyId: string; readonly storyKey: string; readonly track?: InfoBriefingTrack; readonly title: string; readonly summary: string; readonly reason: string;
  readonly tags: readonly string[]; readonly urls: readonly string[]; readonly sources: readonly string[]; readonly avgScore: number; readonly heat: number; readonly publishedAt: number;
}
export interface InfoBriefingStats {
  readonly inputCount: number; readonly prefilteredCount: number; readonly scoredCount: number; readonly passedCount: number;
  readonly clusterCount: number; readonly publishedCount: number; readonly interestCount?: number; readonly globalCount?: number;
}
export interface InfoBriefingItem { readonly id: string; readonly kind?: InfoBriefingKind; readonly generatedAt: number; readonly entries: readonly InfoBriefingEntry[]; readonly markdown: string; readonly stats: InfoBriefingStats }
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
    fetchBriefings: async (limit = 20): Promise<readonly InfoBriefingItem[]> => {
      const b = await api.request<{ briefings?: unknown }>(`/info/briefings?limit=${Math.max(1, Math.floor(limit))}`);
      return Array.isArray(b.briefings) ? b.briefings.filter(isInfoBriefing) : [];
    },
    fetchSources: async (): Promise<readonly InfoSourceConfig[]> => {
      const b = await api.request<{ sources?: unknown }>('/info/sources', { timeoutMs: 5_000 });
      return Array.isArray(b.sources) ? (b.sources as InfoSourceConfig[]) : [];
    },
    saveSources: async (sources: readonly InfoSourceConfig[]): Promise<readonly InfoSourceConfig[]> => {
      const b = await api.request<{ sources?: unknown }>('/info/sources', { method: 'PUT', body: JSON.stringify({ sources }) });
      return Array.isArray(b.sources) ? (b.sources as InfoSourceConfig[]) : [];
    },
    fetchProfile: async (): Promise<InfoProfileData> => api.request<InfoProfileData>('/info/profile', { timeoutMs: 5_000 }),
    saveProfile: async (input: InfoProfileSaveInput): Promise<InfoProfileData> => {
      const b = await api.request<{ profile: InfoProfileData }>('/info/profile', { method: 'PUT', body: JSON.stringify(input) });
      return b.profile;
    },
    run: async (): Promise<InfoRunResult> => api.request<InfoRunResult>('/info/run', { method: 'POST', timeoutMs: 120_000 }),
    sendInteraction: async (input: InfoInteractionInput): Promise<void> => {
      await api.request('/info/interact', { method: 'POST', body: JSON.stringify(input), timeoutMs: 5_000 });
    },
    getPulse: async () => (await api.request<{ enabled?: unknown }>('/info/pulse', { timeoutMs: 5_000 })).enabled === true,
    setPulse: async (enabled: boolean) =>
      (await api.request<{ enabled?: unknown }>('/info/pulse', { method: 'POST', body: JSON.stringify({ enabled }), timeoutMs: 5_000 })).enabled === true,
  };
}
