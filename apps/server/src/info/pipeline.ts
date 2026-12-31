import { randomUUID } from 'node:crypto';
import type { MemoryEntry } from '@kero/core';
import { canonicalizeUrl, runPool, toSafeHttpUrl } from './ingest.ts';
import type {
  BriefingEntry, InfoBriefing, InfoBriefingKind, InfoPipelineConfig,
  InfoPipelineDeps, RawInfoItem,
} from './types.ts';

const DEFAULT_WINDOW_HOURS = 24;
const AD_BATCH_SIZE = 20;

const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

function parseJson(raw: string): Record<string, unknown> | null {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  for (const cand of [s, s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)]) {
    if (!cand) continue;
    try { const p: unknown = JSON.parse(cand); if (typeof p === 'object' && p !== null && !Array.isArray(p)) return p as Record<string, unknown>; } catch {}
  }
  return null;
}

export function formatMemoryContext(memories: readonly MemoryEntry[] | undefined): string {
  if (!memories?.length) return '';
  const order: Record<string, number> = { preference: 0, goal: 1, fact: 2, tentative: 3 };
  return memories.filter((m) => m.kind !== 'conflict').sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
    .map((m) => `[${m.kind}] ${m.text}`).join('\n').slice(0, 1500);
}

function selectEligibleItems(
  items: readonly RawInfoItem[],
  cutoff: number,
  seenUrls?: ReadonlySet<string>,
): RawInfoItem[] {
  const dedup = new Map<string, RawInfoItem>();
  for (const item of items) {
    if (!item.title.trim()) continue;
    if (item.publishedAt < cutoff) continue;
    const key = canonicalizeUrl(item.canonicalUrl || item.url);
    if (seenUrls?.has(key) || seenUrls?.has(item.url)) continue;
    const prev = dedup.get(key);
    if (!prev || (item.summary?.length ?? 0) > (prev.summary?.length ?? 0)) dedup.set(key, item);
  }
  return [...dedup.values()].sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id));
}

async function filterMarketingAds(items: readonly RawInfoItem[], deps: InfoPipelineDeps, cfg?: InfoPipelineConfig): Promise<RawInfoItem[]> {
  if (items.length === 0) return [];
  const adIds = new Set<string>();
  const chunks: RawInfoItem[][] = [];
  for (let i = 0; i < items.length; i += AD_BATCH_SIZE) chunks.push(items.slice(i, i + AD_BATCH_SIZE));
  const sys = [
    '你是营销/广告识别器，按 JSON 返回 {"results":[{"id","isAd"}]}。',
    '只将明显的广告、软文推广、带货、引流、促销活动标为 isAd:true；正常资讯、评测、新品发布、公告均为 false。',
    cfg?.domainRules ? `领域规则：${cfg.domainRules}` : '',
    deps.topic ? `当前分类：${deps.topic.name}` : '',
  ].filter(Boolean).join('\n');

  await runPool(chunks, cfg?.scoreConcurrency ?? 4, async (chunk) => {
    const payload = chunk.map((item) => ({
      id: item.id,
      source: item.sourceName,
      title: item.title,
      ...(item.summary ? { summary: item.summary.slice(0, 240) } : {}),
    }));
    try {
      const res = await deps.model.chat(
        [{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(payload) }],
        { json: true, temperature: 0.1 },
      );
      const list = parseJson(res.content)?.['results'];
      if (!Array.isArray(list)) return;
      for (const x of list) {
        if (typeof x === 'object' && x !== null && typeof (x as Record<string, unknown>)['id'] === 'string' && (x as Record<string, unknown>)['isAd'] === true) {
          adIds.add(String((x as Record<string, unknown>)['id']));
        }
      }
    } catch (err: unknown) {
      console.error('[kero-info] ad filter error:', err instanceof Error ? err.message : String(err));
    }
  });

  return items.filter((item) => !adIds.has(item.id));
}

function toBriefingEntry(item: RawInfoItem, topicName?: string): BriefingEntry {
  const safe = toSafeHttpUrl(canonicalizeUrl(item.url)) ?? toSafeHttpUrl(item.url);
  return {
    storyId: item.id,
    storyKey: canonicalizeUrl(item.canonicalUrl || item.url),
    ...(topicName ? { topic: topicName } : {}),
    track: 'interest',
    title: item.title,
    summary: item.summary ?? '',
    reason: '',
    tags: item.tags ? [...item.tags] : [],
    urls: safe ? [safe] : [],
    sources: [item.sourceName],
    ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
    avgScore: 0,
    heat: 0,
    publishedAt: item.publishedAt,
  };
}

export function formatBriefingMarkdown(entries: readonly BriefingEntry[], generatedAt: number, kind?: InfoBriefingKind): string {
  if (!entries.length) return '';
  const d = new Date(num(generatedAt, Date.now()));
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmt = (list: readonly BriefingEntry[]) => list.map((e, i) => {
    const link = toSafeHttpUrl(e.urls[0])?.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
    const meta = e.avgScore > 0 ? `（${e.sources.length}源 · ${e.avgScore.toFixed(1)}分）` : e.sources.length ? `（${e.sources.join(' · ')}）` : '';
    const lines = [`${i + 1}. **${e.title}**${meta}${link ? ` [原文](${link})` : ''}`];
    if (e.summary) lines.push(`   ${e.summary}`);
    if (e.reason) lines.push(`   关注点：${e.reason}`);
    return lines.join('\n');
  }).join('\n');

  if (kind === 'breaking') return `### 【突发】${dateStr} ${pad(d.getHours())}:${pad(d.getMinutes())} 情报快讯\n\n${fmt(entries)}`;
  if (entries.some((e) => e.topic)) {
    const groups = new Map<string, BriefingEntry[]>();
    for (const e of entries) { const k = e.topic ?? '其他'; const arr = groups.get(k) ?? []; arr.push(e); groups.set(k, arr); }
    return [`### ${dateStr} 订阅速报`, ...[...groups.entries()].map(([name, list]) => `\n#### ${name}\n\n${fmt(list)}`)].join('\n');
  }
  return [`### ${dateStr} 订阅速报`, '', fmt(entries)].join('\n');
}

export async function runInfoPipeline(items: readonly RawInfoItem[], deps: InfoPipelineDeps, cfg?: InfoPipelineConfig): Promise<InfoBriefing> {
  const generatedAt = num(cfg?.now, Date.now());
  const windowHours = num(cfg?.windowHours, DEFAULT_WINDOW_HOURS, 1);
  const cutoff = cfg?.since !== undefined && Number.isFinite(cfg.since) ? cfg.since : generatedAt - windowHours * 3_600_000;
  const eligible = selectEligibleItems(items, cutoff, deps.seenUrls);
  const empty: InfoBriefing = {
    id: randomUUID(), kind: 'scheduled', since: cutoff, generatedAt, entries: [], markdown: '',
    stats: { inputCount: items.length, prefilteredCount: eligible.length, scoredCount: 0, passedCount: 0, clusterCount: eligible.length, publishedCount: 0 },
  };
  if (!eligible.length) return empty;

  const kept = await filterMarketingAds(eligible, deps, { ...cfg, now: generatedAt, windowHours, since: cutoff });
  if (!kept.length) return { ...empty, stats: { ...empty.stats, scoredCount: eligible.length } };

  const entries = kept.map((item) => toBriefingEntry(item, deps.topic?.name));
  return {
    id: randomUUID(), kind: 'scheduled', since: cutoff, generatedAt, entries,
    markdown: formatBriefingMarkdown(entries, generatedAt, 'scheduled'),
    stats: {
      inputCount: items.length,
      prefilteredCount: eligible.length,
      scoredCount: eligible.length,
      passedCount: kept.length,
      clusterCount: eligible.length,
      publishedCount: entries.length,
    },
  };
}
