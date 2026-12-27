import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Channel, JudgeProvider, ModelProvider } from '@kero/shared';
import type { EventBus, MemoryEntry, MemorySystem } from '@kero/core';

export const INFO_EVENTS = { fetched: 'info.fetched', briefing: 'info.briefing', interacted: 'info.interacted' } as const;
export const INFO_PULSE_SOURCE = 'kero-info-pulse';
export const INFO_BRIEFING_SOURCE = 'kero-info';

export type InfoBriefingKind = 'scheduled' | 'breaking';
export type InfoBriefingTrack = 'interest' | 'global' | 'breaking';
export type InfoInteractionAction = 'opened' | 'saved' | 'dismissed' | 'asked';

export interface InfoTagItem { readonly name: string; readonly enabled: boolean }
export interface InfoProfile {
  readonly tags: readonly InfoTagItem[];
  readonly blocked: readonly string[];
  readonly notes: string;
  readonly raw: string;
}

export type InfoSource =
  | { readonly kind: 'rss'; readonly id: string; readonly name: string; readonly url: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'hn'; readonly id: string; readonly name: string; readonly feed?: 'top' | 'new' | 'best'; readonly apiBase?: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'github-releases'; readonly id: string; readonly name: string; readonly repo: string; readonly apiBase?: string; readonly token?: string; readonly limit?: number; readonly enabled?: boolean }
  | { readonly kind: 'json'; readonly id: string; readonly name: string; readonly url: string; readonly itemsPath?: string; readonly limit?: number; readonly enabled?: boolean };

export interface RawInfoItem {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly title: string;
  readonly url: string;
  readonly canonicalUrl: string;
  readonly summary?: string;
  readonly author?: string;
  readonly publishedAt: number;
  readonly fetchedAt: number;
  readonly tags?: readonly string[];
}

export interface SourceFetchError { readonly sourceId: string; readonly sourceName: string; readonly error: string }
export interface IngestResult {
  readonly items: readonly RawInfoItem[];
  readonly totalFetched: number;
  readonly dedupedCount: number;
  readonly errors: readonly SourceFetchError[];
}

export interface RawStoryCluster {
  readonly storyId: string;
  readonly storyKey: string;
  readonly headline: string;
  readonly items: readonly RawInfoItem[];
  readonly independentSources: readonly string[];
  readonly sourceHeat: number;
  readonly latestAt: number;
}

export interface StoryEvaluation {
  readonly cluster: RawStoryCluster;
  readonly isSpam: boolean;
  readonly blocked: boolean;
  readonly fitScore: number;
  readonly objectiveScore: number;
  readonly fitReason: string;
  readonly objectiveReason: string;
  readonly heat: number;
  readonly interestScore: number;
}

export interface BriefingEntry {
  readonly storyId: string;
  readonly storyKey: string;
  readonly track?: InfoBriefingTrack;
  readonly title: string;
  readonly summary: string;
  readonly reason: string;
  readonly tags: readonly string[];
  readonly urls: readonly string[];
  readonly sources: readonly string[];
  readonly avgScore: number;
  readonly heat: number;
  readonly publishedAt: number;
}

export interface BriefingStats {
  readonly inputCount: number;
  readonly prefilteredCount: number;
  readonly scoredCount: number;
  readonly passedCount: number;
  readonly clusterCount: number;
  readonly publishedCount: number;
  readonly interestCount?: number;
  readonly globalCount?: number;
}

export interface InfoBriefing {
  readonly id: string;
  readonly kind?: InfoBriefingKind;
  readonly generatedAt: number;
  readonly entries: readonly BriefingEntry[];
  readonly markdown: string;
  readonly stats: BriefingStats;
}

export interface InfoPipelineConfig {
  readonly domainRules?: string;
  readonly interestMaxEntries?: number;
  readonly globalMaxEntries?: number;
  readonly interestMinFit?: number;
  readonly interestMinQuality?: number;
  readonly globalMinQuality?: number;
  readonly windowHours?: number;
  readonly halfLifeHours?: number;
  readonly clusterThreshold?: number;
  readonly scoreConcurrency?: number;
  readonly now?: number;
}

export interface InfoPipelineDeps {
  readonly model: ModelProvider;
  readonly judge?: JudgeProvider;
  readonly profile?: InfoProfile;
  readonly memories?: readonly MemoryEntry[];
  readonly seenUrls?: ReadonlySet<string>;
  readonly seenStoryKeys?: ReadonlySet<string>;
}

export interface InfoInteractionData {
  readonly action: InfoInteractionAction;
  readonly title: string;
  readonly url?: string;
  readonly storyKey?: string;
  readonly tags?: readonly string[];
  readonly note?: string;
}

export interface InfoPulseOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly judge?: JudgeProvider;
  readonly profileFilePath?: string;
  readonly memoryFilePath?: string;
  readonly config?: InfoPipelineConfig;
  readonly intervalMs?: number;
  readonly cooldownMs?: number;
  readonly dedupLookbackDays?: number;
  readonly breakingMinScore?: number;
  readonly breakingMinSources?: number;
  readonly breakingSingleMinScore?: number;
  readonly breakingMaxEntries?: number;
  readonly breakingJudgeThreshold?: number;
}

export interface InfoRouteHelpers {
  readonly readObject: (req: IncomingMessage) => Promise<Record<string, unknown>>;
  readonly sendJson: (res: ServerResponse, status: number, payload: unknown) => void;
}

export interface InfoRunResult {
  readonly ok: boolean;
  readonly acted: boolean;
  readonly ingest: { readonly fetched: number; readonly totalFetched: number; readonly dedupedCount: number; readonly errors: readonly SourceFetchError[] };
  readonly briefing?: InfoBriefing;
}

export interface InfoControllerOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly dataDir: string;
  readonly judge?: JudgeProvider;
  readonly memory?: MemorySystem;
  readonly memoryFilePath?: string;
  readonly config?: InfoPipelineConfig;
  readonly intervalMs?: number;
  readonly dedupLookbackDays?: number;
}

export interface InfoController {
  readonly matches: (pathname: string) => boolean;
  readonly handleRequest: (req: IncomingMessage, res: ServerResponse, url: URL, method: string, helpers: InfoRouteHelpers) => Promise<boolean>;
  readonly stop: () => void;
}
