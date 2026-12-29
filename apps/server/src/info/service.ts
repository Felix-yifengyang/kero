import { randomUUID } from 'node:crypto';
import { loadMemoryEntries, type DocStore, type EventBus, type MemoryEntry } from '@kero/core';
import type { ModelProvider } from '@kero/shared';
import { canonicalizeUrl, feedSourceId, ingestFeeds, toSafeHttpUrl } from './ingest.ts';
import { formatBriefingMarkdown, runInfoPipeline } from './pipeline.ts';
import { INFO_PROFILE_DOC, loadInfoProfile } from './profile.ts';
import {
  INFO_BRIEFING_SOURCE, INFO_EVENTS,
  type BriefingEntry, type InfoBriefing, type InfoController, type InfoControllerOptions,
  type InfoFeedItem, type InfoInteractionAction, type InfoInteractionData, type InfoPipelineConfig,
  type InfoProfile, type InfoRunResult, type RawInfoItem,
} from './types.ts';

export const INFO_MEMORY_INSTRUCTIONS =
  '这条情报交互反馈是否反映用户对特定主题、方向或信息源的稳定兴趣或排斥？偶发点开算否，明确收藏/追问/不感兴趣记为 preference 或 tentative。';

const INFO_PATHS = new Set(['/info/briefings', '/info/run', '/info/interact']);
const DEFAULT_PER_TOPIC_MAX = 4;
const ACTIONS: Record<InfoInteractionAction, string> = { opened: '打开了', saved: '收藏了', dismissed: '不感兴趣', asked: '追问了' };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fb: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fb;

async function ingestFeedsToBus(profile: InfoProfile, bus: EventBus, now = Date.now()) {
  const unique = new Map<string, InfoFeedItem>();
  for (const t of profile.topics) {
    for (const f of t.feeds) {
      if (!f.enabled) continue;
      const key = canonicalizeUrl(f.url);
      if (!unique.has(key)) unique.set(key, f);
    }
  }
  const res = await ingestFeeds([...unique.values()], { now });
  if (res.items.length > 0) {
    await bus.emit({ type: INFO_EVENTS.fetched, source: 'kero-info-ingest', ts: now, data: res });
  }
  return res;
}

export function formatInteractionObservation(data: InfoInteractionData, timeText: string): string | null {
  const title = data.title.trim();
  if (!title) return null;
  const tags = (data.tags ?? []).map((t) => t.trim()).filter(Boolean);
  return [`[${timeText}] 情报反馈：用户${ACTIONS[data.action]}《${title}》${tags.length ? `（标签：${tags.join('、')}）` : ''}`, data.note?.trim() ? `备注：${data.note.trim()}` : ''].filter(Boolean).join('；');
}

async function loadDedupSets(bus: EventBus, now: number, days: number) {
  const seenUrls = new Set<string>();
  const seenStoryKeys = new Set<string>();
  if (days <= 0) return { seenUrls, seenStoryKeys };
  const since = now - days * 86_400_000;
  const events = await bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, since, order: 'desc', limit: 200 });
  for (const ev of events) {
    const entries = isRec(ev.data) && Array.isArray(ev.data['entries']) ? ev.data['entries'] : [];
    for (const e of entries) {
      if (!isRec(e)) continue;
      if (typeof e['storyKey'] === 'string' && e['storyKey'].trim()) seenStoryKeys.add(e['storyKey'].trim());
      if (Array.isArray(e['urls'])) for (const u of e['urls']) { const safe = toSafeHttpUrl(u); if (safe) { seenUrls.add(safe); seenUrls.add(canonicalizeUrl(safe)); } }
    }
  }
  return { seenUrls, seenStoryKeys };
}

async function loadContextFiles(docs?: DocStore, profileDocName = INFO_PROFILE_DOC, memoryPath?: string): Promise<{ profile?: InfoProfile; memories?: readonly MemoryEntry[] }> {
  let profile: InfoProfile | undefined;
  let memories: readonly MemoryEntry[] | undefined;
  if (docs) try { profile = await loadInfoProfile(docs, profileDocName); } catch {}
  if (memoryPath) try { memories = await loadMemoryEntries(memoryPath); } catch {}
  return { ...(profile ? { profile } : {}), ...(memories ? { memories } : {}) };
}

export interface PublishBriefingOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly docs?: DocStore;
  readonly profileDocName?: string;
  readonly memoryFilePath?: string;
  readonly config?: InfoPipelineConfig;
  readonly dedupLookbackDays?: number;
  readonly now?: number;
}

export async function publishInfoBriefing(items: readonly RawInfoItem[], opt: PublishBriefingOptions): Promise<InfoBriefing> {
  const now = num(opt.now ?? opt.config?.now, Date.now());
  const [{ seenUrls, seenStoryKeys }, ctx] = await Promise.all([
    loadDedupSets(opt.bus, now, num(opt.dedupLookbackDays, 7, 0)),
    loadContextFiles(opt.docs, opt.profileDocName, opt.memoryFilePath),
  ]);
  const windowHours = opt.config?.windowHours ?? (ctx.profile && ctx.profile.maxAgeDays > 0 ? ctx.profile.maxAgeDays * 24 : undefined);
  const perTopicMax = opt.config?.interestMaxEntries ?? DEFAULT_PER_TOPIC_MAX;
  const eff: InfoPipelineConfig = { ...opt.config, now, interestMaxEntries: perTopicMax, ...(windowHours !== undefined ? { windowHours } : {}) };
  const topics = ctx.profile?.topics ?? [];
  const entries: BriefingEntry[] = [];
  const stats = { inputCount: 0, prefilteredCount: 0, scoredCount: 0, passedCount: 0, clusterCount: 0, publishedCount: 0 };

  for (const topic of topics) {
    const srcIds = new Set(topic.feeds.filter((f) => f.enabled).map((f) => feedSourceId(f.url)));
    if (srcIds.size === 0) continue;
    const topicItems = items.filter((i) => srcIds.has(i.sourceId));
    if (topicItems.length === 0) continue;
    const res = await runInfoPipeline(topicItems, { model: opt.model, ...ctx, topic, seenUrls, seenStoryKeys }, eff);
    entries.push(...res.entries);
    stats.inputCount += res.stats.inputCount;
    stats.prefilteredCount += res.stats.prefilteredCount;
    stats.scoredCount += res.stats.scoredCount;
    stats.passedCount += res.stats.passedCount;
    stats.clusterCount += res.stats.clusterCount;
    stats.publishedCount += res.stats.publishedCount;
  }

  const briefing: InfoBriefing = {
    id: randomUUID(), kind: 'scheduled', generatedAt: now, entries,
    markdown: formatBriefingMarkdown(entries, now, 'scheduled'),
    stats,
  };
  if (briefing.entries.length > 0) {
    await opt.bus.emit({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, ts: now, data: briefing });
  }
  return briefing;
}

export function createInfoController(opt: InfoControllerOptions): InfoController {
  opt.docs.register(INFO_PROFILE_DOC);
  let running = false;

  const offBriefing = opt.emitSse
    ? opt.bus.on(INFO_EVENTS.briefing, (event) => {
        if (event.source === INFO_BRIEFING_SOURCE) opt.emitSse?.('briefing', event.data);
      })
    : undefined;

  return {
    name: 'info',
    matches: (p) => INFO_PATHS.has(p),
    stop: () => { offBriefing?.(); },
    async handleRequest(req, res, url, method, { readObject, sendJson }) {
      if (!INFO_PATHS.has(url.pathname)) return false;
      if (url.pathname === '/info/briefings') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
        const lim = Math.floor(num(Number(url.searchParams.get('limit') || 20), -1, 1, 100));
        if (lim < 1) return sendJson(res, 400, { error: 'limit 无效' }), true;
        const events = await opt.bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, order: 'desc', limit: lim });
        const briefings = [...events].sort((x, y) => y.ts - x.ts || y.id.localeCompare(x.id)).slice(0, lim)
          .map((e) => e.data).filter((d): d is InfoBriefing => isRec(d) && typeof d['id'] === 'string' && Array.isArray(d['entries']));
        return sendJson(res, 200, { briefings }), true;
      }
      if (url.pathname === '/info/run') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
        if (running) return sendJson(res, 409, { error: '情报拉取正在进行中' }), true;
        running = true;
        try {
          const profile = await loadInfoProfile(opt.docs);
          const ingest = await ingestFeedsToBus(profile, opt.bus);
          const briefing = await publishInfoBriefing(ingest.items, {
            bus: opt.bus,
            model: opt.model,
            docs: opt.docs,
            ...(opt.memoryFilePath ? { memoryFilePath: opt.memoryFilePath } : {}),
            ...(opt.config ? { config: opt.config } : {}),
            ...(opt.dedupLookbackDays !== undefined ? { dedupLookbackDays: opt.dedupLookbackDays } : {}),
          });
          const payload: InfoRunResult = {
            ok: true, acted: briefing.entries.length > 0,
            ingest: { fetched: ingest.items.length, totalFetched: ingest.totalFetched, dedupedCount: ingest.dedupedCount, errors: ingest.errors },
            ...(briefing.entries.length > 0 ? { briefing } : {}),
          };
          return sendJson(res, 200, payload), true;
        } finally { running = false; }
      }
      if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
      const b = await readObject(req);
      const action = b['action'];
      const title = typeof b['title'] === 'string' ? b['title'].trim() : '';
      if ((action !== 'opened' && action !== 'saved' && action !== 'dismissed' && action !== 'asked') || !title) return sendJson(res, 400, { error: 'action 或 title 无效' }), true;
      const safeUrl = b['url'] !== undefined ? toSafeHttpUrl(b['url']) : undefined;
      if (b['url'] !== undefined && !safeUrl) return sendJson(res, 400, { error: 'url 无效' }), true;
      const data: InfoInteractionData = {
        action, title, ...(safeUrl ? { url: safeUrl } : {}),
        ...(typeof b['storyKey'] === 'string' && b['storyKey'].trim() ? { storyKey: b['storyKey'].trim() } : {}),
        ...(Array.isArray(b['tags']) ? { tags: b['tags'].filter((t): t is string => typeof t === 'string') } : {}),
        ...(typeof b['note'] === 'string' && b['note'].trim() ? { note: b['note'].trim() } : {}),
      };
      const ev = await opt.bus.emit({ type: INFO_EVENTS.interacted, source: 'info-web', data });
      const obs = formatInteractionObservation(data, new Date(ev.ts).toLocaleString('zh-CN', { hour12: false }));
      if (opt.memory && obs) void opt.memory.processObservation(obs, ev.id, INFO_MEMORY_INSTRUCTIONS).catch((e: unknown) => console.error('[kero-info]', e instanceof Error ? e.message : String(e)));
      return sendJson(res, 201, { ok: true, id: ev.id }), true;
    },
  };
}
