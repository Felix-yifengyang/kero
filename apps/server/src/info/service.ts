import { randomUUID } from 'node:crypto';
import { loadMemoryEntries, type DocStore, type EventBus, type MemoryEntry } from '@kero/core';
import type { ModelProvider } from '@kero/shared';
import { canonicalizeUrl, feedSourceId, ingestFeeds, toSafeHttpUrl } from './ingest.ts';
import { formatBriefingMarkdown, runInfoPipeline } from './pipeline.ts';
import { INFO_PROFILE_DOC, loadInfoProfile } from './profile.ts';
import {
  INFO_BRIEFING_SOURCE, INFO_EVENTS,
  type BriefingEntry, type InfoBriefing, type InfoBriefingTrigger, type InfoController,
  type InfoControllerOptions, type InfoFeedItem, type InfoInteractionAction, type InfoInteractionData,
  type InfoPipelineConfig, type InfoProfile, type InfoRunResult, type RawInfoItem,
} from './types.ts';

export const INFO_MEMORY_INSTRUCTIONS =
  '这条情报交互反馈是否反映用户对特定主题、方向或信息源的稳定兴趣或排斥？偶发点开算否，明确收藏/追问/不感兴趣记为 preference 或 tentative。';

const INFO_PATHS = new Set(['/info/briefings', '/info/items', '/info/run', '/info/interact']);
const INFO_INGEST_SOURCE = 'kero-info-ingest';
const DEFAULT_WINDOW_HOURS = 24;
const DEFAULT_INGEST_INTERVAL_MS = 2 * 3_600_000;
const DEFAULT_DAILY_HOUR = 9;
const DAILY_RETRY_MS = 15_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const FETCH_DEDUP_LOOKBACK_MS = 48 * 3_600_000;
const ACTIONS: Record<InfoInteractionAction, string> = { opened: '打开了', saved: '收藏了', dismissed: '不感兴趣', asked: '追问了' };
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fb: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fb;

export function getNextDailyRunAt(now: number, hour = DEFAULT_DAILY_HOUR, minute = 0): number {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  const today = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), hour, minute) - SHANGHAI_OFFSET_MS;
  return today > now ? today : today + 86_400_000;
}

function parseRawInfoItem(v: unknown): RawInfoItem | undefined {
  if (!isRec(v)) return undefined;
  const id = typeof v['id'] === 'string' ? v['id'] : '';
  const sourceId = typeof v['sourceId'] === 'string' ? v['sourceId'] : '';
  const sourceName = typeof v['sourceName'] === 'string' ? v['sourceName'] : '';
  const title = typeof v['title'] === 'string' ? v['title'] : '';
  const url = typeof v['url'] === 'string' ? toSafeHttpUrl(v['url']) : undefined;
  const publishedAt = typeof v['publishedAt'] === 'number' && Number.isFinite(v['publishedAt']) ? v['publishedAt'] : Number.NaN;
  if (!id || !sourceId || !sourceName || !title || !url || !Number.isFinite(publishedAt)) return undefined;
  const canonicalUrl = typeof v['canonicalUrl'] === 'string' && v['canonicalUrl'].trim() ? v['canonicalUrl'].trim() : canonicalizeUrl(url);
  const fetchedAt = typeof v['fetchedAt'] === 'number' && Number.isFinite(v['fetchedAt']) ? v['fetchedAt'] : publishedAt;
  const summary = typeof v['summary'] === 'string' && v['summary'].trim() ? v['summary'] : undefined;
  const author = typeof v['author'] === 'string' && v['author'].trim() ? v['author'] : undefined;
  const imageUrl = typeof v['imageUrl'] === 'string' ? toSafeHttpUrl(v['imageUrl']) : undefined;
  const tags = Array.isArray(v['tags']) ? v['tags'].filter((t): t is string => typeof t === 'string' && Boolean(t.trim())) : [];
  return {
    id, sourceId, sourceName, title, url, canonicalUrl, publishedAt, fetchedAt,
    ...(summary ? { summary } : {}), ...(author ? { author } : {}), ...(imageUrl ? { imageUrl } : {}), ...(tags.length ? { tags } : {}),
  };
}

function mergeRawItems(...groups: readonly (readonly RawInfoItem[])[]): RawInfoItem[] {
  const dedup = new Map<string, RawInfoItem>();
  for (const list of groups) {
    for (const item of list) {
      const key = canonicalizeUrl(item.canonicalUrl || item.url);
      const prev = dedup.get(key);
      if (!prev || (item.summary?.length ?? 0) > (prev.summary?.length ?? 0)) dedup.set(key, item);
    }
  }
  return [...dedup.values()];
}

async function loadCachedIngestItems(bus: EventBus, sinceTs: number): Promise<RawInfoItem[]> {
  const events = await bus.query({ type: INFO_EVENTS.fetched, source: INFO_INGEST_SOURCE, since: sinceTs, order: 'desc', limit: 200 });
  const lists: RawInfoItem[][] = [];
  for (const ev of events) {
    if (!isRec(ev.data) || !Array.isArray(ev.data['items'])) continue;
    const parsed: RawInfoItem[] = [];
    for (const raw of ev.data['items']) {
      const item = parseRawInfoItem(raw);
      if (item) parsed.push(item);
    }
    if (parsed.length > 0) lists.push(parsed);
  }
  return mergeRawItems(...lists);
}

async function loadLastPullTs(bus: EventBus): Promise<number | undefined> {
  const pulled = await bus.query({ type: INFO_EVENTS.pulled, source: INFO_BRIEFING_SOURCE, order: 'desc', limit: 1 });
  const ev = pulled[0];
  if (ev) {
    const until = isRec(ev.data) ? ev.data['until'] : undefined;
    return typeof until === 'number' && Number.isFinite(until) ? until : ev.ts;
  }
  const briefings = await bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, order: 'desc', limit: 1 });
  return briefings[0]?.ts;
}

async function ingestFeedsToBus(profile: InfoProfile, bus: EventBus, now = Date.now()) {
  const unique = new Map<string, InfoFeedItem>();
  for (const t of profile.topics) {
    for (const f of t.feeds) {
      if (!f.enabled) continue;
      const key = canonicalizeUrl(f.url);
      if (!unique.has(key)) unique.set(key, f);
    }
  }
  const [res, cached] = await Promise.all([
    ingestFeeds([...unique.values()], { now }),
    loadCachedIngestItems(bus, now - FETCH_DEDUP_LOOKBACK_MS),
  ]);
  const seenKeys = new Set(cached.map((i) => canonicalizeUrl(i.canonicalUrl || i.url)));
  const newItems = res.items.filter((i) => !seenKeys.has(canonicalizeUrl(i.canonicalUrl || i.url)));
  if (newItems.length > 0) {
    await bus.emit({
      type: INFO_EVENTS.fetched,
      source: INFO_INGEST_SOURCE,
      ts: now,
      data: { items: newItems, totalFetched: res.totalFetched, dedupedCount: res.dedupedCount, errors: res.errors },
    });
  }
  return { ...res, activeCount: unique.size, newCount: newItems.length };
}

export function formatInteractionObservation(data: InfoInteractionData, timeText: string): string | null {
  const title = data.title.trim();
  if (!title) return null;
  const tags = (data.tags ?? []).map((t) => t.trim()).filter(Boolean);
  return [`[${timeText}] 情报反馈：用户${ACTIONS[data.action]}《${title}》${tags.length ? `（标签：${tags.join('、')}）` : ''}`, data.note?.trim() ? `备注：${data.note.trim()}` : ''].filter(Boolean).join('；');
}

async function loadDedupSets(bus: EventBus, now: number, days: number) {
  const seenUrls = new Set<string>();
  if (days <= 0) return { seenUrls };
  const since = now - days * 86_400_000;
  const events = await bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, since, order: 'desc', limit: 200 });
  for (const ev of events) {
    const entries = isRec(ev.data) && Array.isArray(ev.data['entries']) ? ev.data['entries'] : [];
    for (const e of entries) {
      if (!isRec(e)) continue;
      if (Array.isArray(e['urls'])) for (const u of e['urls']) { const safe = toSafeHttpUrl(u); if (safe) { seenUrls.add(safe); seenUrls.add(canonicalizeUrl(safe)); } }
    }
  }
  return { seenUrls };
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
  readonly trigger?: InfoBriefingTrigger;
  readonly now?: number;
}

export async function publishInfoBriefing(items: readonly RawInfoItem[], opt: PublishBriefingOptions): Promise<InfoBriefing> {
  const now = num(opt.now ?? opt.config?.now, Date.now());
  const [{ seenUrls }, ctx] = await Promise.all([
    loadDedupSets(opt.bus, now, num(opt.dedupLookbackDays, 7, 0)),
    loadContextFiles(opt.docs, opt.profileDocName, opt.memoryFilePath),
  ]);
  const windowHours = opt.config?.windowHours ?? DEFAULT_WINDOW_HOURS;
  const since = opt.config?.since !== undefined && Number.isFinite(opt.config.since)
    ? opt.config.since
    : now - windowHours * 3_600_000;
  const eff: InfoPipelineConfig = { ...opt.config, now, windowHours, since };
  const topics = ctx.profile?.topics ?? [];
  const entries: BriefingEntry[] = [];
  const stats = { inputCount: 0, prefilteredCount: 0, scoredCount: 0, passedCount: 0, clusterCount: 0, publishedCount: 0 };

  for (const topic of topics) {
    const srcIds = new Set(topic.feeds.filter((f) => f.enabled).map((f) => feedSourceId(f.url)));
    if (srcIds.size === 0) continue;
    const topicItems = items.filter((i) => srcIds.has(i.sourceId));
    if (topicItems.length === 0) continue;
    const res = await runInfoPipeline(topicItems, { model: opt.model, ...ctx, topic, seenUrls }, eff);
    entries.push(...res.entries);
    stats.inputCount += res.stats.inputCount;
    stats.prefilteredCount += res.stats.prefilteredCount;
    stats.scoredCount += res.stats.scoredCount;
    stats.passedCount += res.stats.passedCount;
    stats.clusterCount += res.stats.clusterCount;
    stats.publishedCount += res.stats.publishedCount;
  }

  const briefing: InfoBriefing = {
    id: randomUUID(), kind: 'scheduled', ...(opt.trigger ? { trigger: opt.trigger } : {}), since, generatedAt: now, entries,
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
  let stopped = false;
  let ingestTimer: NodeJS.Timeout | undefined;
  let dailyTimer: NodeJS.Timeout | undefined;

  const offBriefing = opt.emitSse
    ? opt.bus.on(INFO_EVENTS.briefing, (event) => {
        if (event.source === INFO_BRIEFING_SOURCE) opt.emitSse?.('briefing', event.data);
      })
    : undefined;

  const executePull = async (trigger: InfoBriefingTrigger): Promise<InfoRunResult> => {
    const now = Date.now();
    const [profile, lastPullTs] = await Promise.all([
      loadInfoProfile(opt.docs),
      loadLastPullTs(opt.bus),
    ]);
    const since = lastPullTs !== undefined
      ? Math.min(lastPullTs, now)
      : now - (opt.config?.windowHours ?? DEFAULT_WINDOW_HOURS) * 3_600_000;
    const [ingest, cached] = await Promise.all([
      ingestFeedsToBus(profile, opt.bus, now),
      loadCachedIngestItems(opt.bus, since - 3_600_000),
    ]);
    const merged = mergeRawItems(ingest.items, cached);
    const briefing = await publishInfoBriefing(merged, {
      bus: opt.bus,
      model: opt.model,
      docs: opt.docs,
      trigger,
      now,
      ...(opt.memoryFilePath ? { memoryFilePath: opt.memoryFilePath } : {}),
      config: { ...opt.config, since },
      ...(opt.dedupLookbackDays !== undefined ? { dedupLookbackDays: opt.dedupLookbackDays } : {}),
    });
    const allFailed = ingest.activeCount > 0 && ingest.errors.length >= ingest.activeCount;
    if (!allFailed) {
      await opt.bus.emit({
        type: INFO_EVENTS.pulled,
        source: INFO_BRIEFING_SOURCE,
        ts: now,
        data: { trigger, since, until: now, count: briefing.entries.length },
      });
    }
    return {
      ok: true,
      acted: briefing.entries.length > 0,
      ingest: { fetched: ingest.items.length, totalFetched: ingest.totalFetched, dedupedCount: ingest.dedupedCount, errors: ingest.errors },
      ...(briefing.entries.length > 0 ? { briefing } : {}),
    };
  };

  const runBackgroundIngest = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const profile = await loadInfoProfile(opt.docs);
      await ingestFeedsToBus(profile, opt.bus, Date.now());
    } catch (err: unknown) {
      console.error('[kero-info] ingest error:', err instanceof Error ? err.message : String(err));
    } finally { running = false; }
  };

  const dailyHour = Math.floor(num(opt.dailyHour, DEFAULT_DAILY_HOUR, 0, 23));
  const scheduleDaily = (delayMs?: number) => {
    if (stopped) return;
    const wait = delayMs ?? Math.max(1_000, getNextDailyRunAt(Date.now(), dailyHour) - Date.now());
    dailyTimer = setTimeout(() => {
      if (stopped) return;
      if (running) { scheduleDaily(DAILY_RETRY_MS); return; }
      running = true;
      void executePull('daily')
        .catch((err: unknown) => console.error('[kero-info] daily pull error:', err instanceof Error ? err.message : String(err)))
        .finally(() => { running = false; scheduleDaily(); });
    }, wait);
    dailyTimer.unref?.();
  };

  if (opt.autoSchedule !== false) {
    const intervalMs = Math.max(60_000, num(opt.ingestIntervalMs, DEFAULT_INGEST_INTERVAL_MS, 60_000));
    ingestTimer = setInterval(() => { void runBackgroundIngest(); }, intervalMs);
    ingestTimer.unref?.();
    scheduleDaily();
  }

  return {
    name: 'info',
    matches: (p) => INFO_PATHS.has(p),
    stop: () => {
      stopped = true;
      if (ingestTimer) clearInterval(ingestTimer);
      if (dailyTimer) clearTimeout(dailyTimer);
      ingestTimer = undefined;
      dailyTimer = undefined;
      offBriefing?.();
    },
    async handleRequest(req, res, url, method, { readObject, sendJson }) {
      if (!INFO_PATHS.has(url.pathname)) return false;
      if (url.pathname === '/info/items') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
        const limitRaw = Number(url.searchParams.get('limit') || 30);
        const lim = Math.floor(num(limitRaw, -1, 1, 100));
        if (lim < 1) return sendJson(res, 400, { error: 'limit 无效' }), true;
        const reqTopic = url.searchParams.get('topic')?.trim() || '';
        const reqSource = url.searchParams.get('source')?.trim() || '';
        const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
        const cursorRaw = url.searchParams.get('cursor')?.trim() || '';
        let curTs: number | undefined;
        let curId = '';
        if (cursorRaw) {
          const idx = cursorRaw.indexOf(':');
          const tsPart = idx > 0 ? Number(cursorRaw.slice(0, idx)) : Number.NaN;
          if (!Number.isFinite(tsPart) || idx <= 0) return sendJson(res, 400, { error: 'cursor 无效' }), true;
          curTs = tsPart;
          curId = cursorRaw.slice(idx + 1);
        }

        const events = await opt.bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, order: 'desc', limit: 500 });
        const seen = new Set<string>();
        const allEntries: BriefingEntry[] = [];
        for (const ev of events) {
          const list = isRec(ev.data) && Array.isArray(ev.data['entries']) ? ev.data['entries'] : [];
          for (const raw of list) {
            if (!isRec(raw) || typeof raw['storyId'] !== 'string' || typeof raw['title'] !== 'string') continue;
            const entry = raw as unknown as BriefingEntry;
            const key = entry.storyKey || entry.storyId;
            if (seen.has(key)) continue;
            seen.add(key);
            allEntries.push(entry);
          }
        }
        allEntries.sort((a, b) => b.publishedAt - a.publishedAt || b.storyId.localeCompare(a.storyId));

        const topicCounts = new Map<string, number>();
        for (const e of allEntries) {
          const t = e.topic?.trim() || '未分类';
          topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
        }
        const topics = [...topicCounts.entries()].map(([name, count]) => ({ name, count }));
        const activeTopic = reqTopic && topicCounts.has(reqTopic) ? reqTopic : (topics[0]?.name ?? '');

        const topicPool = activeTopic
          ? allEntries.filter((e) => (e.topic?.trim() || '未分类') === activeTopic)
          : [];
        const sourceCounts = new Map<string, number>();
        for (const e of topicPool) {
          for (const s of e.sources) sourceCounts.set(s, (sourceCounts.get(s) ?? 0) + 1);
        }
        const sources = [...sourceCounts.entries()].map(([name, count]) => ({ name, count }));
        const activeSource = reqSource && sourceCounts.has(reqSource) ? reqSource : '';

        const filtered = topicPool.filter((e) => {
          if (activeSource && !e.sources.includes(activeSource)) return false;
          if (!q) return true;
          return e.title.toLowerCase().includes(q)
            || e.summary.toLowerCase().includes(q)
            || e.sources.some((s) => s.toLowerCase().includes(q))
            || e.tags.some((t) => t.toLowerCase().includes(q));
        });

        const afterCursor = curTs === undefined
          ? filtered
          : filtered.filter((e) => e.publishedAt < curTs || (e.publishedAt === curTs && e.storyId.localeCompare(curId) < 0));
        const page = afterCursor.slice(0, lim);
        const hasMore = afterCursor.length > lim;
        const last = page[page.length - 1];
        const nextCursor = hasMore && last ? `${last.publishedAt}:${last.storyId}` : undefined;

        return sendJson(res, 200, {
          items: page,
          hasMore,
          ...(nextCursor ? { nextCursor } : {}),
          activeTopic,
          topics,
          sources,
        }), true;
      }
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
          const payload = await executePull('manual');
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
