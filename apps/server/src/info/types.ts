import type { JudgeProvider, ModelProvider } from '@kero/shared';
import type { DocStore, EventBus, MemoryEntry, MemorySystem } from '@kero/core';
import type { ServerModule, ServerRouteHelpers } from '../module.ts';

export const INFO_EVENTS = {
  fetched: 'info.fetched',
  briefing: 'info.briefing',
  pulled: 'info.pulled',
  interacted: 'info.interacted',
} as const;
export const INFO_BRIEFING_SOURCE = 'kero-info';

export type InfoBriefingKind = 'scheduled' | 'breaking';
export type InfoBriefingTrigger = 'daily' | 'manual';
export type InfoBriefingTrack = 'interest' | 'breaking';
export type InfoInteractionAction = 'opened' | 'saved' | 'dismissed' | 'asked';

export interface InfoFeedItem { readonly name: string; readonly url: string; readonly enabled: boolean }
export interface InfoTopic {
  readonly name: string;
  readonly feeds: readonly InfoFeedItem[];
}
export interface InfoProfile {
  readonly topics: readonly InfoTopic[];
  readonly raw: string;
}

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
  readonly imageUrl?: string;
  readonly tags?: readonly string[];
}

export interface SourceFetchError { readonly sourceId: string; readonly sourceName: string; readonly error: string }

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
  readonly objectiveScore: number;
  readonly objectiveReason: string;
  readonly heat: number;
}

export interface BriefingEntry {
  readonly storyId: string;
  readonly storyKey: string;
  readonly topic?: string;
  readonly track?: InfoBriefingTrack;
  readonly title: string;
  readonly summary: string;
  readonly reason: string;
  readonly tags: readonly string[];
  readonly urls: readonly string[];
  readonly sources: readonly string[];
  readonly imageUrl?: string;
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
}

export interface InfoBriefing {
  readonly id: string;
  readonly kind?: InfoBriefingKind;
  readonly trigger?: InfoBriefingTrigger;
  readonly since?: number;
  readonly generatedAt: number;
  readonly entries: readonly BriefingEntry[];
  readonly markdown: string;
  readonly stats: BriefingStats;
}

export interface InfoPipelineConfig {
  readonly domainRules?: string;
  readonly interestMaxEntries?: number;
  readonly since?: number;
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
  readonly topic?: InfoTopic;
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

export type InfoRouteHelpers = ServerRouteHelpers;

export interface InfoRunResult {
  readonly ok: boolean;
  readonly acted: boolean;
  readonly ingest: { readonly fetched: number; readonly totalFetched: number; readonly dedupedCount: number; readonly errors: readonly SourceFetchError[] };
  readonly briefing?: InfoBriefing;
}

export interface InfoControllerOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly docs: DocStore;
  readonly emitSse?: (event: string, data: unknown) => void;
  readonly memory?: MemorySystem;
  readonly memoryFilePath?: string;
  readonly config?: InfoPipelineConfig;
  readonly dedupLookbackDays?: number;
  readonly autoSchedule?: boolean;
  readonly ingestIntervalMs?: number;
  readonly dailyHour?: number;
}

export type InfoController = ServerModule;
