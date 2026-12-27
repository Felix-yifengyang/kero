import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { loadMemoryEntries, Pulse, type EventBus, type MemoryEntry } from '@kero/core';
import type { KeroEvent } from '@kero/shared';
import { canonicalizeUrl, ingestSources, isValidGithubRepo, toSafeHttpUrl, type IngestOptions } from './ingest.ts';
import { clusterRawItems, evaluateStories, formatBriefingMarkdown, runInfoPipeline, writeBriefingEntries } from './pipeline.ts';
import { loadInfoProfile, MAX_INFO_PROFILE_BYTES, saveInfoProfile, serializeInfoProfileMarkdown } from './profile.ts';
import {
  INFO_BRIEFING_SOURCE, INFO_EVENTS, INFO_PULSE_SOURCE,
  type InfoBriefing, type InfoController, type InfoControllerOptions, type InfoInteractionAction,
  type InfoInteractionData, type InfoProfile, type InfoPulseOptions, type InfoRunResult,
  type InfoSource, type IngestResult, type RawInfoItem,
} from './types.ts';

export const DEFAULT_INFO_SOURCES: readonly InfoSource[] = [
  { kind: 'hn', id: 'hn-top', name: 'Hacker News', feed: 'top', limit: 20, enabled: true },
  { kind: 'rss', id: 'nodejs-blog', name: 'Node.js Blog', url: 'https://nodejs.org/en/feed/blog.xml', limit: 15, enabled: true },
  { kind: 'github-releases', id: 'gh-mcp-spec', name: 'MCP Spec Releases', repo: 'modelcontextprotocol/modelcontextprotocol', limit: 10, enabled: true },
];
export const INFO_MEMORY_INSTRUCTIONS =
  '这条情报交互反馈是否反映用户对特定主题、方向或信息源的稳定兴趣或排斥？偶发点开算否，明确收藏/追问/不感兴趣记为 preference 或 tentative。';

const INFO_PATHS = new Set(['/info/briefings', '/info/sources', '/info/profile', '/info/run', '/info/interact', '/info/pulse']);
const ACTIONS: Record<InfoInteractionAction, string> = { opened: '打开了', saved: '收藏了', dismissed: '不感兴趣', asked: '追问了' };
const CTRL = /[\u0000-\u001f\u007f]/;
const NOTES_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fb: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fb;

export async function ingestSourcesToBus(sources: readonly InfoSource[], bus: EventBus, opt?: IngestOptions): Promise<IngestResult> {
  const res = await ingestSources(sources, opt);
  if (res.items.length > 0) {
    await bus.emit({ type: INFO_EVENTS.fetched, source: 'kero-info-ingest', ...(opt?.now && Number.isFinite(opt.now) ? { ts: opt.now } : {}), data: res });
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
  const [sched, brk] = await Promise.all([
    bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, since, order: 'desc', limit: 200 }),
    bus.query({ type: INFO_EVENTS.briefing, source: INFO_PULSE_SOURCE, since, order: 'desc', limit: 200 }),
  ]);
  for (const ev of [...sched, ...brk]) {
    const entries = isRec(ev.data) && Array.isArray(ev.data['entries']) ? ev.data['entries'] : [];
    for (const e of entries) {
      if (!isRec(e)) continue;
      if (typeof e['storyKey'] === 'string' && e['storyKey'].trim()) seenStoryKeys.add(e['storyKey'].trim());
      if (Array.isArray(e['urls'])) for (const u of e['urls']) { const safe = toSafeHttpUrl(u); if (safe) { seenUrls.add(safe); seenUrls.add(canonicalizeUrl(safe)); } }
    }
  }
  return { seenUrls, seenStoryKeys };
}

async function loadContextFiles(profilePath?: string, memoryPath?: string): Promise<{ profile?: InfoProfile; memories?: readonly MemoryEntry[] }> {
  let profile: InfoProfile | undefined;
  let memories: readonly MemoryEntry[] | undefined;
  if (profilePath) try { profile = await loadInfoProfile(profilePath); } catch {}
  if (memoryPath) try { memories = await loadMemoryEntries(memoryPath); } catch {}
  return { ...(profile ? { profile } : {}), ...(memories ? { memories } : {}) };
}

export interface PublishBriefingOptions {
  readonly bus: EventBus;
  readonly model: InfoPulseOptions['model'];
  readonly judge?: InfoPulseOptions['judge'];
  readonly profileFilePath?: string;
  readonly memoryFilePath?: string;
  readonly config?: InfoPulseOptions['config'];
  readonly dedupLookbackDays?: number;
  readonly now?: number;
}

export async function publishInfoBriefing(items: readonly RawInfoItem[], opt: PublishBriefingOptions): Promise<InfoBriefing> {
  const now = num(opt.now ?? opt.config?.now, Date.now());
  const [{ seenUrls, seenStoryKeys }, ctx] = await Promise.all([
    loadDedupSets(opt.bus, now, num(opt.dedupLookbackDays, 7, 0)),
    loadContextFiles(opt.profileFilePath, opt.memoryFilePath),
  ]);
  const briefing = await runInfoPipeline(items, { model: opt.model, ...(opt.judge ? { judge: opt.judge } : {}), ...ctx, seenUrls, seenStoryKeys }, { ...opt.config, now });
  if (briefing.entries.length > 0) {
    await opt.bus.emit({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, ts: now, data: briefing });
  }
  return briefing;
}

function extractItems(events: readonly KeroEvent[]): RawInfoItem[] {
  const map = new Map<string, RawInfoItem>();
  for (const ev of events) {
    if (ev.type !== INFO_EVENTS.fetched || !isRec(ev.data) || !Array.isArray(ev.data['items'])) continue;
    for (const r of ev.data['items']) {
      if (!isRec(r)) continue;
      const safeUrl = toSafeHttpUrl(r['url']);
      if (!safeUrl || typeof r['id'] !== 'string' || typeof r['sourceId'] !== 'string' || typeof r['sourceName'] !== 'string' || typeof r['title'] !== 'string' || typeof r['publishedAt'] !== 'number' || typeof r['fetchedAt'] !== 'number') continue;
      const canonicalUrl = canonicalizeUrl(safeUrl);
      const item: RawInfoItem = {
        id: r['id'], sourceId: r['sourceId'], sourceName: r['sourceName'], title: r['title'], url: safeUrl, canonicalUrl,
        publishedAt: r['publishedAt'], fetchedAt: r['fetchedAt'],
        ...(typeof r['summary'] === 'string' ? { summary: r['summary'] } : {}),
        ...(typeof r['author'] === 'string' ? { author: r['author'] } : {}),
        ...(Array.isArray(r['tags']) ? { tags: r['tags'].filter((t): t is string => typeof t === 'string') } : {}),
      };
      const k = `${item.sourceId}\0${canonicalUrl}`;
      const prev = map.get(k);
      if (!prev || (item.summary?.length ?? 0) > (prev.summary?.length ?? 0)) map.set(k, item);
    }
  }
  return [...map.values()];
}

export function createInfoPulse(opt: InfoPulseOptions): Pulse {
  const minScore = num(opt.breakingMinScore, 8.2, 0, 10);
  const minSources = Math.floor(num(opt.breakingMinSources, 2, 1));
  const singleMin = num(opt.breakingSingleMinScore, 9.0, 0, 10);
  const maxEntries = Math.floor(num(opt.breakingMaxEntries, 2, 1, 10));
  const judgeMin = num(opt.breakingJudgeThreshold, 0.7, 0, 1);

  return new Pulse({
    bus: opt.bus, source: INFO_PULSE_SOURCE, filter: (e) => e.type === INFO_EVENTS.fetched,
    intervalMs: num(opt.intervalMs, 3_600_000, 1_000, 2_147_483_647),
    cooldownMs: num(opt.cooldownMs, 30 * 60_000, 0),
    onBatch: async ({ events, now, latestEventId }) => {
      const items = extractItems(events);
      if (!items.length) return { acted: false };
      const [{ seenUrls, seenStoryKeys }, ctx] = await Promise.all([
        loadDedupSets(opt.bus, now, num(opt.dedupLookbackDays, 7, 0)),
        loadContextFiles(opt.profileFilePath, opt.memoryFilePath),
      ]);
      const eff = { ...opt.config, now };
      const clusters = clusterRawItems(items, eff, seenUrls, seenStoryKeys);
      if (!clusters.length) return { acted: false };
      const evals = await evaluateStories(clusters, { model: opt.model, ...(opt.judge ? { judge: opt.judge } : {}), ...ctx }, eff);
      const cands = evals
        .filter((e) => !e.isSpam && !e.blocked && ((e.objectiveScore >= minScore && e.cluster.independentSources.length >= minSources) || e.objectiveScore >= singleMin))
        .sort((a, b) => b.heat - a.heat || b.objectiveScore - a.objectiveScore).slice(0, maxEntries);
      if (!cands.length) return { acted: false, meta: { breakingCandidates: 0 } };

      if (opt.judge) {
        try {
          const ans = (await opt.judge.judge(
            { candidates: cands.map((c) => ({ headline: c.cluster.headline, score: c.objectiveScore, sources: c.cluster.independentSources.length })) },
            { breaking: { type: 'noul', instructions: '这些高分事件是否包含值得立刻破例打扰用户的重大突发新闻？常规更新或普通报道算否。' } },
          ))['breaking'];
          if (ans?.type !== 'noul' || !Number.isFinite(ans.noul) || ans.noul < judgeMin) return { acted: false, meta: { gated: true } };
        } catch {
          return { acted: false, meta: { judgeError: true } };
        }
      }

      const entries = await writeBriefingEntries(cands.map((evaluation) => ({ evaluation, track: 'breaking' as const })), { model: opt.model, ...ctx }, eff);
      if (!entries.length) return { acted: false };
      const briefing: InfoBriefing = {
        id: randomUUID(), kind: 'breaking', generatedAt: now, entries,
        markdown: formatBriefingMarkdown(entries, now, 'breaking'),
        stats: { inputCount: items.length, prefilteredCount: clusters.reduce((s, c) => s + c.items.length, 0), scoredCount: evals.length, passedCount: cands.length, clusterCount: clusters.length, publishedCount: entries.length },
      };
      await opt.channel.send(briefing.markdown);
      await opt.bus.emit({ type: INFO_EVENTS.briefing, source: INFO_PULSE_SOURCE, ts: now, cause: latestEventId, data: briefing });
      await opt.bus.emit({ type: 'agent.replied', source: INFO_PULSE_SOURCE, ts: now, cause: latestEventId, data: { text: briefing.markdown } });
      return { acted: true, meta: { briefingId: briefing.id, published: entries.length } };
    },
  });
}

const stripToken = (s: InfoSource): InfoSource => (s.kind === 'github-releases' ? (({ token: _t, ...rest }) => rest)(s) : s);

function validateSources(raw: unknown, existingTokens: ReadonlyMap<string, string>): { ok: true; value: InfoSource[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length > 50) return { ok: false, error: 'sources 须为不超过 50 项的数组' };
  const seen = new Set<string>();
  const out: InfoSource[] = [];
  for (const item of raw) {
    if (!isRec(item)) return { ok: false, error: 'source 项须为对象' };
    const id = typeof item['id'] === 'string' ? item['id'].trim() : '';
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(id) || seen.has(id)) return { ok: false, error: `无效或重复 id：${id}` };
    if (!name || name.length > 80 || CTRL.test(name)) return { ok: false, error: `无效名称：${id}` };
    seen.add(id);
    const limit = item['limit'] === undefined ? undefined : Math.floor(num(item['limit'], -1));
    if (limit !== undefined && (limit < 1 || limit > 100)) return { ok: false, error: `${id}.limit 须在 1-100` };
    const base = { id, name, ...(limit !== undefined ? { limit } : {}), ...(typeof item['enabled'] === 'boolean' ? { enabled: item['enabled'] } : {}) };
    if (item['kind'] === 'rss' || item['kind'] === 'json') {
      const url = toSafeHttpUrl(item['url']);
      if (!url) return { ok: false, error: `${id}.url 须为 http/https 地址` };
      const itemsPath = item['kind'] === 'json' && typeof item['itemsPath'] === 'string' && item['itemsPath'].trim() ? item['itemsPath'].trim() : undefined;
      if (itemsPath && (itemsPath.length > 200 || itemsPath.split('.').some((s) => !s.trim() || ['__proto__', 'constructor', 'prototype'].includes(s.trim())))) return { ok: false, error: `${id}.itemsPath 非法` };
      out.push(item['kind'] === 'rss' ? { kind: 'rss', ...base, url } : { kind: 'json', ...base, url, ...(itemsPath ? { itemsPath } : {}) });
    } else if (item['kind'] === 'hn') {
      const feed = item['feed'] === 'new' || item['feed'] === 'best' ? item['feed'] : 'top';
      const apiBase = typeof item['apiBase'] === 'string' && item['apiBase'].trim() ? toSafeHttpUrl(item['apiBase']) : undefined;
      if (item['apiBase'] && !apiBase) return { ok: false, error: `${id}.apiBase 非法` };
      out.push({ kind: 'hn', ...base, feed, ...(apiBase ? { apiBase } : {}) });
    } else if (item['kind'] === 'github-releases') {
      const repo = typeof item['repo'] === 'string' ? item['repo'].trim() : '';
      if (!isValidGithubRepo(repo)) return { ok: false, error: `${id}.repo 须为 owner/repo` };
      const rawTok = item['token'];
      const token = rawTok === undefined ? existingTokens.get(id) : typeof rawTok === 'string' && rawTok.trim() && !CTRL.test(rawTok) ? rawTok.trim() : undefined;
      out.push({ kind: 'github-releases', ...base, repo, ...(token ? { token } : {}) });
    } else return { ok: false, error: `未知 kind：${String(item['kind'])}` };
  }
  return { ok: true, value: out };
}

export function createInfoController(opt: InfoControllerOptions): InfoController {
  const sourcesPath = resolve(opt.dataDir, 'info-sources.json');
  const profilePath = resolve(opt.dataDir, 'INFO.md');
  const intervalMs = Math.floor(num(opt.intervalMs ?? Number(process.env['KERO_INFO_INTERVAL_MS']), 3_600_000, 1_000, 2_147_483_647));
  const infoPulse = createInfoPulse({
    bus: opt.bus, model: opt.model, channel: opt.channel, intervalMs, profileFilePath: profilePath,
    ...(opt.judge ? { judge: opt.judge } : {}), ...(opt.memoryFilePath ? { memoryFilePath: opt.memoryFilePath } : {}),
    ...(opt.config ? { config: opt.config } : {}), ...(opt.dedupLookbackDays !== undefined ? { dedupLookbackDays: opt.dedupLookbackDays } : {}),
  });
  infoPulse.start();
  infoPulse.stop();

  let running = false;
  let pulseEnabled = false;
  let timer: NodeJS.Timeout | undefined;

  const loadSources = async (): Promise<readonly InfoSource[]> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(sourcesPath, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : isRec(parsed) ? parsed['sources'] : undefined;
      const v = validateSources(list, new Map());
      if (!v.ok) throw new Error(v.error);
      return v.value;
    } catch (err: unknown) {
      if ((err as { code?: unknown } | null)?.code === 'ENOENT') return DEFAULT_INFO_SOURCES;
      throw err;
    }
  };
  const loadTokens = async () => {
    const map = new Map<string, string>();
    try {
      const list = await loadSources();
      for (const s of list) if (s.kind === 'github-releases' && s.token) map.set(s.id, s.token);
    } catch {}
    return map;
  };
  const stop = () => { pulseEnabled = false; if (timer) { clearInterval(timer); timer = undefined; } infoPulse.stop(); };

  return {
    matches: (p) => INFO_PATHS.has(p),
    stop,
    async handleRequest(req, res, url, method, { readObject, sendJson }) {
      if (!INFO_PATHS.has(url.pathname)) return false;
      if (url.pathname === '/info/briefings') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
        const lim = Math.floor(num(Number(url.searchParams.get('limit') || 20), -1, 1, 100));
        if (lim < 1) return sendJson(res, 400, { error: 'limit 无效' }), true;
        const [a, b] = await Promise.all([
          opt.bus.query({ type: INFO_EVENTS.briefing, source: INFO_BRIEFING_SOURCE, order: 'desc', limit: lim }),
          opt.bus.query({ type: INFO_EVENTS.briefing, source: INFO_PULSE_SOURCE, order: 'desc', limit: lim }),
        ]);
        const briefings = [...a, ...b].sort((x, y) => y.ts - x.ts || y.id.localeCompare(x.id)).slice(0, lim)
          .map((e) => e.data).filter((d): d is InfoBriefing => isRec(d) && typeof d['id'] === 'string' && Array.isArray(d['entries']));
        return sendJson(res, 200, { briefings }), true;
      }
      if (url.pathname === '/info/sources') {
        if (method === 'GET') return sendJson(res, 200, { sources: (await loadSources()).map(stripToken) }), true;
        if (method === 'PUT') {
          const v = validateSources((await readObject(req))['sources'], await loadTokens());
          if (!v.ok) return sendJson(res, 400, { error: v.error }), true;
          await mkdir(opt.dataDir, { recursive: true });
          await writeFile(sourcesPath, `${JSON.stringify(v.value, null, 2)}\n`, 'utf8');
          return sendJson(res, 200, { ok: true, sources: v.value.map(stripToken) }), true;
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
      }
      if (url.pathname === '/info/profile') {
        if (method === 'GET') return sendJson(res, 200, await loadInfoProfile(profilePath)), true;
        if (method === 'PUT') {
          const body = await readObject(req);
          let md: string;
          if (body['raw'] !== undefined) {
            if (typeof body['raw'] !== 'string' || NOTES_CTRL.test(body['raw']) || Buffer.byteLength(body['raw'], 'utf8') > MAX_INFO_PROFILE_BYTES) {
              return sendJson(res, 400, { error: 'raw 无效或超限' }), true;
            }
            md = body['raw'];
          } else if (Array.isArray(body['tags']) && body['tags'].length <= 100) {
            const tags = body['tags'].flatMap((t) => (isRec(t) && typeof t['name'] === 'string' && typeof t['enabled'] === 'boolean' ? [{ name: t['name'], enabled: t['enabled'] }] : []));
            const blocked = Array.isArray(body['blocked']) ? body['blocked'].filter((b): b is string => typeof b === 'string').slice(0, 100) : [];
            const notes = typeof body['notes'] === 'string' ? body['notes'] : '';
            md = serializeInfoProfileMarkdown({ tags, blocked, notes });
          } else return sendJson(res, 400, { error: '须提供 raw 或 tags' }), true;
          return sendJson(res, 200, { ok: true, profile: await saveInfoProfile(profilePath, md) }), true;
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
      }
      if (url.pathname === '/info/run') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
        if (running) return sendJson(res, 409, { error: '情报拉取正在进行中' }), true;
        running = true;
        try {
          const ingest = await ingestSourcesToBus(await loadSources(), opt.bus);
          const briefing = await publishInfoBriefing(ingest.items, {
            bus: opt.bus, model: opt.model, profileFilePath: profilePath,
            ...(opt.judge ? { judge: opt.judge } : {}), ...(opt.memoryFilePath ? { memoryFilePath: opt.memoryFilePath } : {}),
            ...(opt.config ? { config: opt.config } : {}), ...(opt.dedupLookbackDays !== undefined ? { dedupLookbackDays: opt.dedupLookbackDays } : {}),
          });
          const payload: InfoRunResult = {
            ok: true, acted: briefing.entries.length > 0,
            ingest: { fetched: ingest.items.length, totalFetched: ingest.totalFetched, dedupedCount: ingest.dedupedCount, errors: ingest.errors },
            ...(briefing.entries.length > 0 ? { briefing } : {}),
          };
          return sendJson(res, 200, payload), true;
        } finally { running = false; }
      }
      if (url.pathname === '/info/interact') {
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
      }
      if (method === 'GET') return sendJson(res, 200, { enabled: pulseEnabled }), true;
      if (method === 'POST') {
        const enabled = (await readObject(req))['enabled'];
        if (typeof enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled 必须是布尔值' }), true;
        pulseEnabled = enabled;
        if (enabled && !timer) {
          timer = setInterval(() => {
            if (running) return;
            running = true;
            void (async () => { await ingestSourcesToBus(await loadSources(), opt.bus); await infoPulse.runOnce(); })()
              .catch((e: unknown) => console.error('[kero-info]', e instanceof Error ? e.message : String(e)))
              .finally(() => { running = false; });
          }, intervalMs);
        } else if (!enabled && timer) { clearInterval(timer); timer = undefined; }
        return sendJson(res, 200, { enabled: pulseEnabled }), true;
      }
      return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
    },
  };
}
