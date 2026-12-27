import { createHash, randomUUID } from 'node:crypto';
import type { ChatMessage } from '@kero/shared';
import type { MemoryEntry } from '@kero/core';
import { canonicalizeUrl, toSafeHttpUrl } from './ingest.ts';
import { formatProfileContext, hasActiveProfileInterests } from './profile.ts';
import type {
  BriefingEntry, InfoBriefing, InfoBriefingKind, InfoBriefingTrack, InfoPipelineConfig,
  InfoPipelineDeps, RawInfoItem, RawStoryCluster, StoryEvaluation,
} from './types.ts';

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'about', 'after', 'how', 'why', 'what',
  'new', 'release', 'releases', 'released', 'announce', 'announces', 'launch', 'launches', 'update', 'updates',
  '发布', '推出', '宣布', '更新', '全新', '正式', '的', '了', '在', '是', '与', '和',
]);
const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const round = (v: number, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits;

export function tokenizeText(text: string): Set<string> {
  const s = text.normalize('NFKC').toLowerCase();
  const out = new Set<string>();
  for (const m of s.matchAll(/[a-z]+(?:[-/]\d+(?:\.\d+)*[a-z]?)+|\d+(?:\.\d+)*|[a-z][a-z0-9]*/g)) {
    const t = m[0];
    if ((t.length >= 2 || /^\d+$/.test(t)) && !STOP.has(t)) out.add(t);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    if (seg.length === 1 && !STOP.has(seg)) out.add(seg);
    for (let i = 0; i < seg.length - 1; i++) { const bi = seg.slice(i, i + 2); if (!STOP.has(bi)) out.add(bi); }
  }
  return out;
}

export const makeStoryKey = (headline: string): string => [...tokenizeText(headline)].sort().slice(0, 16).join('|') || headline.trim().toLowerCase().slice(0, 40);

function hasVersionConflict(a: Set<string>, b: Set<string>): boolean {
  const products = (set: Set<string>) => {
    const map = new Map<string, Set<string>>();
    for (const t of set) { const m = /^([a-z]+)[-/](\d+(?:\.\d+)*[a-z]?)$/.exec(t); if (m) { const s = map.get(m[1]!) ?? new Set(); s.add(m[2]!); map.set(m[1]!, s); } }
    return map;
  };
  const pa = products(a), pb = products(b);
  for (const [k, va] of pa) { const vb = pb.get(k); if (vb && ![...va].some((v) => vb.has(v))) return true; }
  const nums = (set: Set<string>) => [...set].filter((t) => /^\d+(?:\.\d+)*$/.test(t) && !/^(19|20)\d{2}$/.test(t));
  const na = nums(a), nb = nums(b);
  return na.length > 0 && nb.length > 0 && !na.some((v) => nb.includes(v));
}

function similarTokens(a: Set<string>, b: Set<string>, threshold: number): boolean {
  if (a.size === 0 || b.size === 0 || hasVersionConflict(a, b)) return false;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  if (inter === 0) return false;
  const minSize = Math.min(a.size, b.size);
  return inter / (a.size + b.size - inter) >= threshold || (minSize >= 3 && inter / minSize >= 0.6);
}

export function computeRawStoryHeat(items: readonly RawInfoItem[], now: number, windowHours = 48, halfLifeHours = 24) {
  const win = num(windowHours, 48, 1);
  const half = num(halfLifeHours, 24, 0.1);
  const bestBySrc = new Map<string, number>();
  let latestAt = 0;
  for (const item of items) {
    if (item.publishedAt > now + 2 * 3_600_000) continue;
    const ageH = Math.max(0, (now - item.publishedAt) / 3_600_000);
    if (ageH > win) continue;
    const decay = 0.5 ** (ageH / half);
    if (decay > (bestBySrc.get(item.sourceId) ?? 0)) bestBySrc.set(item.sourceId, decay);
    if (item.publishedAt > latestAt) latestAt = item.publishedAt;
  }
  const sourceHeat = round([...bestBySrc.values()].reduce((s, v) => s + v, 0), 3);
  return { independentSources: [...bestBySrc.keys()], sourceHeat, latestAt };
}

export function clusterRawItems(items: readonly RawInfoItem[], cfg?: InfoPipelineConfig, seenUrls?: ReadonlySet<string>, seenStoryKeys?: ReadonlySet<string>): readonly RawStoryCluster[] {
  const now = num(cfg?.now, Date.now());
  const winH = num(cfg?.windowHours, 48, 1);
  const halfH = num(cfg?.halfLifeHours, 24, 0.1);
  const threshold = num(cfg?.clusterThreshold, 0.42, 0.05, 1);
  const eligible = items
    .filter((i) => i.title.trim().length >= 4 && !seenUrls?.has(i.canonicalUrl) && i.publishedAt <= now + 2 * 3_600_000 && (now - i.publishedAt) <= winH * 3_600_000)
    .sort((a, b) => b.publishedAt - a.publishedAt || (b.summary?.length ?? 0) - (a.summary?.length ?? 0) || a.canonicalUrl.localeCompare(b.canonicalUrl) || a.id.localeCompare(b.id));

  const groups: { lead: RawInfoItem; leadTokens: Set<string>; urls: Set<string>; items: RawInfoItem[] }[] = [];
  for (const item of eligible) {
    const tokens = tokenizeText(item.title);
    const match = groups.find((g) => g.urls.has(item.canonicalUrl) || similarTokens(tokens, g.leadTokens, threshold));
    if (match) { match.items.push(item); match.urls.add(item.canonicalUrl); }
    else groups.push({ lead: item, leadTokens: tokens, urls: new Set([item.canonicalUrl]), items: [item] });
  }
  const seenSets = [...(seenStoryKeys ?? [])].map((k) => new Set(k.split('|').filter(Boolean)));
  const clusters: RawStoryCluster[] = [];
  for (const g of groups) {
    const { independentSources, sourceHeat, latestAt } = computeRawStoryHeat(g.items, now, winH, halfH);
    if (independentSources.length === 0) continue;
    const storyKey = makeStoryKey(g.lead.title);
    if (seenStoryKeys?.has(storyKey) || seenSets.some((s) => similarTokens(g.leadTokens, s, threshold))) continue;
    clusters.push({
      storyId: createHash('sha256').update(storyKey).digest('hex').slice(0, 12),
      storyKey, headline: g.lead.title, items: g.items, independentSources, sourceHeat, latestAt,
    });
  }
  return clusters.sort((a, b) => b.sourceHeat - a.sourceHeat || b.latestAt - a.latestAt || a.storyId.localeCompare(b.storyId));
}

export function formatMemoryContext(memories: readonly MemoryEntry[] | undefined): string {
  if (!memories?.length) return '';
  const order: Record<string, number> = { preference: 0, goal: 1, fact: 2, tentative: 3 };
  return memories.filter((m) => m.kind !== 'conflict').sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))
    .map((m) => `[${m.kind}] ${m.text}`).join('\n').slice(0, 1500);
}

function parseJson(raw: string): Record<string, unknown> | null {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  for (const cand of [s, s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)]) {
    if (!cand) continue;
    try { const p: unknown = JSON.parse(cand); if (typeof p === 'object' && p !== null && !Array.isArray(p)) return p as Record<string, unknown>; } catch {}
  }
  return null;
}

const toScore = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.min(10, Math.max(0, n)) : 0;
};

async function mapPool<T, R>(items: readonly T[], conc: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const n = Math.max(1, Math.min(Math.floor(num(conc, 4, 1)), items.length || 1));
  const out = new Array<R>(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]!); } }));
  return out;
}

function buildEval(cluster: RawStoryCluster, hasSignal: boolean, raw: { isSpam: boolean; blocked: boolean; fitScore: number; objectiveScore: number; fitReason: string; objectiveReason: string }): StoryEvaluation {
  const fitScore = hasSignal && !raw.blocked && !raw.isSpam ? round(toScore(raw.fitScore)) : 0;
  const objectiveScore = !raw.isSpam ? round(toScore(raw.objectiveScore)) : 0;
  return {
    cluster, isSpam: raw.isSpam, blocked: raw.blocked, fitScore, objectiveScore,
    fitReason: raw.fitReason, objectiveReason: raw.objectiveReason,
    heat: round(cluster.sourceHeat * objectiveScore, 3),
    interestScore: hasSignal && !raw.blocked && !raw.isSpam ? round(fitScore * 0.65 + objectiveScore * 0.35) : 0,
  };
}

export async function evaluateStories(clusters: readonly RawStoryCluster[], deps: InfoPipelineDeps, cfg?: InfoPipelineConfig): Promise<readonly StoryEvaluation[]> {
  if (clusters.length === 0) return [];
  const profileText = formatProfileContext(deps.profile);
  const memoryText = formatMemoryContext(deps.memories);
  const hasSignal = hasActiveProfileInterests(deps.profile) || memoryText.length > 0;
  const blockList = (deps.profile?.blocked ?? []).map((b) => b.trim().toLowerCase()).filter((b) => b.length >= 2);
  const isHardBlocked = (c: RawStoryCluster) => {
    if (!blockList.length) return false;
    const hay = [c.headline, ...c.items.flatMap((i) => [i.title, ...(i.tags ?? [])])].join(' ').toLowerCase();
    return blockList.some((kw) => hay.includes(kw));
  };

  const results = new Map<string, StoryEvaluation>();
  const pending: RawStoryCluster[] = [];
  for (const c of clusters) {
    if (isHardBlocked(c)) results.set(c.storyId, buildEval(c, hasSignal, { isSpam: false, blocked: true, fitScore: 0, objectiveScore: 0, fitReason: '命中屏蔽词', objectiveReason: '命中屏蔽词' }));
    else pending.push(c);
  }

  if (deps.judge) {
    const evals = await mapPool(pending, cfg?.scoreConcurrency ?? 4, async (c) => {
      try {
        const state = {
          headline: c.headline, sources: c.independentSources.length,
          summaries: c.items.slice(0, 2).map((i) => i.summary).filter(Boolean),
          ...(profileText ? { profile: profileText } : {}), ...(memoryText ? { memory: memoryText } : {}),
        };
        const ans = await deps.judge!.judge(state, {
          spam: { type: 'noul', instructions: '是否为广告、纯水帖或无实质内容的标题党？' },
          quality: { type: 'noul', instructions: '客观评估实质份量、信息增量与证据强度（严禁因大厂/名校/融资/术语给高分）。' },
          ...(hasSignal ? {
            fit: { type: 'noul', instructions: '对照用户偏好(profile)与记忆(memory)，该事件与用户兴趣/关注标签的匹配程度？' },
            blocked: { type: 'noul', instructions: '该事件是否命中用户的屏蔽/不看雷区？' },
          } : {}),
        });
        const r = (k: string) => { const a = ans[k]; return a?.type === 'noul' && Number.isFinite(a.noul) ? Math.min(1, Math.max(0, a.noul)) : 0; };
        return buildEval(c, hasSignal, {
          isSpam: r('spam') >= 0.7, blocked: hasSignal && r('blocked') >= 0.65,
          fitScore: hasSignal ? r('fit') * 10 : 0, objectiveScore: r('quality') * 10,
          fitReason: hasSignal ? '匹配个人偏好与记忆' : '', objectiveReason: '行业客观价值评估',
        });
      } catch {
        return buildEval(c, hasSignal, { isSpam: false, blocked: false, fitScore: 0, objectiveScore: 0, fitReason: '', objectiveReason: '评估失败' });
      }
    });
    for (const e of evals) results.set(e.cluster.storyId, e);
  } else {
    const chunks: RawStoryCluster[][] = [];
    for (let i = 0; i < pending.length; i += 15) chunks.push(pending.slice(i, i + 15));
    const sys = [
      '你是严格的情报评估器，按 JSON 返回 {"evaluations":[{"storyId","isSpam","blocked","fitScore","objectiveScore","fitReason","objectiveReason"}]}。',
      'objectiveScore(0-10)只看实质份量/信息增量/证据强度，禁止因大厂/名校/融资/术语加分；fitScore(0-10)对照用户偏好与记忆打分（无偏好时填0）。理由各不超过25字。',
      cfg?.domainRules ? `领域规则：${cfg.domainRules}` : '',
      profileText ? `用户偏好：\n${profileText}` : '', memoryText ? `长期记忆：\n${memoryText}` : '',
    ].filter(Boolean).join('\n');

    await mapPool(chunks, cfg?.scoreConcurrency ?? 4, async (chunk) => {
      const payload = chunk.map((c) => ({ storyId: c.storyId, headline: c.headline, sources: c.independentSources.length, summary: c.items[0]?.summary?.slice(0, 240) }));
      try {
        const res = await deps.model.chat([{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(payload) }], { json: true, temperature: 0.2 });
        const list = parseJson(res.content)?.['evaluations'];
        const byId = new Map<string, Record<string, unknown>>();
        if (Array.isArray(list)) for (const x of list) if (typeof x === 'object' && x !== null && typeof (x as Record<string, unknown>)['storyId'] === 'string') byId.set(String((x as Record<string, unknown>)['storyId']), x as Record<string, unknown>);
        for (const c of chunk) {
          const rec = byId.get(c.storyId);
          results.set(c.storyId, buildEval(c, hasSignal, {
            isSpam: rec?.['isSpam'] === true, blocked: rec?.['blocked'] === true,
            fitScore: toScore(rec?.['fitScore']), objectiveScore: toScore(rec?.['objectiveScore']),
            fitReason: typeof rec?.['fitReason'] === 'string' ? rec['fitReason'].trim() : '',
            objectiveReason: typeof rec?.['objectiveReason'] === 'string' ? rec['objectiveReason'].trim() : '',
          }));
        }
      } catch {
        for (const c of chunk) results.set(c.storyId, buildEval(c, hasSignal, { isSpam: false, blocked: false, fitScore: 0, objectiveScore: 0, fitReason: '', objectiveReason: '评估失败' }));
      }
    });
  }
  return clusters.map((c) => results.get(c.storyId)!);
}

export function selectDualTrackStories(evals: readonly StoryEvaluation[], hasSignal: boolean, cfg?: InfoPipelineConfig) {
  const iMax = Math.floor(num(cfg?.interestMaxEntries, 5, 0, 50));
  const gMax = Math.floor(num(cfg?.globalMaxEntries, 3, 0, 50));
  const iFit = num(cfg?.interestMinFit, 6.0, 0, 10);
  const iQual = num(cfg?.interestMinQuality, 5.0, 0, 10);
  const gQual = num(cfg?.globalMinQuality, 6.8, 0, 10);
  const interest = hasSignal
    ? evals.filter((e) => !e.isSpam && !e.blocked && e.fitScore >= iFit && e.objectiveScore >= iQual)
      .sort((a, b) => b.interestScore - a.interestScore || b.fitScore - a.fitScore || b.cluster.latestAt - a.cluster.latestAt).slice(0, iMax)
    : [];
  const picked = new Set(interest.map((e) => e.cluster.storyId));
  const global = evals.filter((e) => !picked.has(e.cluster.storyId) && !e.isSpam && !e.blocked && e.objectiveScore >= gQual)
    .sort((a, b) => b.heat - a.heat || b.objectiveScore - a.objectiveScore || b.cluster.latestAt - a.cluster.latestAt).slice(0, gMax);
  return { interest, global };
}

export interface SelectedStoryForWriting { readonly evaluation: StoryEvaluation; readonly track: InfoBriefingTrack }

export async function writeBriefingEntries(selected: readonly SelectedStoryForWriting[], deps: InfoPipelineDeps, cfg?: InfoPipelineConfig): Promise<readonly BriefingEntry[]> {
  const profileCtx = formatProfileContext(deps.profile);
  const memCtx = formatMemoryContext(deps.memories);
  const sys = [
    '你是极简中文情报编辑，输出 JSON {"title","summary","reason","tags"}：title≤28字无标题党，summary 1-2句事实，reason 1句（interest写命中哪条偏好/记忆，global写行业影响，breaking写紧迫影响），tags 1-3个短词。',
    cfg?.domainRules ? `领域规则：${cfg.domainRules}` : '', profileCtx ? `偏好：\n${profileCtx}` : '', memCtx ? `记忆：\n${memCtx}` : '',
  ].filter(Boolean).join('\n');

  return mapPool(selected, cfg?.scoreConcurrency ?? 4, async ({ evaluation: ev, track }) => {
    const items = [...ev.cluster.items].sort((a, b) => b.publishedAt - a.publishedAt);
    const nameById = new Map(items.map((i) => [i.sourceId, i.sourceName]));
    const urls = [...new Set(items.map((i) => toSafeHttpUrl(canonicalizeUrl(i.url)) ?? toSafeHttpUrl(i.url)).filter((u): u is string => Boolean(u)))];
    const sources = [...new Set(ev.cluster.independentSources.map((id) => nameById.get(id) ?? id))];
    const rawTags = [...new Map(items.flatMap((i) => i.tags ?? []).map((t) => [t.toLowerCase(), t])).values()].slice(0, 3);
    const fallback: BriefingEntry = {
      storyId: ev.cluster.storyId, storyKey: ev.cluster.storyKey, track, title: ev.cluster.headline,
      summary: items[0]?.summary?.slice(0, 180) || ev.cluster.headline,
      reason: (track === 'interest' ? ev.fitReason : ev.objectiveReason) || '高价值更新',
      tags: rawTags, urls, sources, avgScore: track === 'interest' ? ev.interestScore : ev.objectiveScore,
      heat: ev.heat, publishedAt: ev.cluster.latestAt,
    };
    try {
      const msgs: ChatMessage[] = [
        { role: 'system', content: sys },
        { role: 'user', content: JSON.stringify({ track, headline: ev.cluster.headline, sources, items: items.slice(0, 3).map((i) => ({ title: i.title, summary: i.summary?.slice(0, 220) })) }) },
      ];
      const p = parseJson((await deps.model.chat(msgs, { json: true, temperature: 0.2 })).content);
      if (!p) return fallback;
      const tags = Array.isArray(p['tags']) ? [...new Map(p['tags'].filter((t): t is string => typeof t === 'string' && Boolean(t.trim())).map((t) => [t.trim().toLowerCase(), t.trim()])).values()].slice(0, 3) : [];
      return {
        ...fallback,
        title: typeof p['title'] === 'string' && p['title'].trim() ? p['title'].trim() : fallback.title,
        summary: typeof p['summary'] === 'string' && p['summary'].trim() ? p['summary'].trim() : fallback.summary,
        reason: typeof p['reason'] === 'string' && p['reason'].trim() ? p['reason'].trim() : fallback.reason,
        tags: tags.length ? tags : fallback.tags,
      };
    } catch {
      return fallback;
    }
  });
}

export function formatBriefingMarkdown(entries: readonly BriefingEntry[], generatedAt: number, kind?: InfoBriefingKind): string {
  if (!entries.length) return '';
  const d = new Date(num(generatedAt, Date.now()));
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fmt = (list: readonly BriefingEntry[]) => list.map((e, i) => {
    const link = toSafeHttpUrl(e.urls[0])?.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
    return `${i + 1}. **${e.title}**（${e.sources.length}源 · ${e.avgScore.toFixed(1)}分）\n   ${e.summary}\n   关注点：${e.reason}${link ? ` [原文](${link})` : ''}`;
  }).join('\n');

  if (kind === 'breaking') return `### 【突发】${dateStr} ${pad(d.getHours())}:${pad(d.getMinutes())} 情报快讯\n\n${fmt(entries)}`;
  const interest = entries.filter((e) => e.track === 'interest');
  const global = entries.filter((e) => e.track !== 'interest');
  return [
    `### ${dateStr} 情报速报`,
    ...(interest.length ? ['', '#### 我关心的', fmt(interest)] : []),
    ...(global.length ? ['', '#### 破茧热点', fmt(global)] : []),
  ].join('\n');
}

export async function runInfoPipeline(items: readonly RawInfoItem[], deps: InfoPipelineDeps, cfg?: InfoPipelineConfig): Promise<InfoBriefing> {
  const generatedAt = num(cfg?.now, Date.now());
  const eff: InfoPipelineConfig = { ...cfg, now: generatedAt };
  const clusters = clusterRawItems(items, eff, deps.seenUrls, deps.seenStoryKeys);
  const prefilteredCount = clusters.reduce((s, c) => s + c.items.length, 0);
  const empty = (scored = 0, passed = 0): InfoBriefing => ({
    id: randomUUID(), kind: 'scheduled', generatedAt, entries: [], markdown: '',
    stats: { inputCount: items.length, prefilteredCount, scoredCount: scored, passedCount: passed, clusterCount: clusters.length, publishedCount: 0, interestCount: 0, globalCount: 0 },
  });
  if (!clusters.length) return empty();

  const evals = await evaluateStories(clusters, deps, eff);
  const passedCount = evals.filter((e) => !e.isSpam && !e.blocked).length;
  const hasSignal = hasActiveProfileInterests(deps.profile) || formatMemoryContext(deps.memories).length > 0;
  const { interest, global } = selectDualTrackStories(evals, hasSignal, eff);
  const selected: SelectedStoryForWriting[] = [
    ...interest.map((evaluation) => ({ evaluation, track: 'interest' as const })),
    ...global.map((evaluation) => ({ evaluation, track: 'global' as const })),
  ];
  if (!selected.length) return empty(evals.length, passedCount);

  const entries = await writeBriefingEntries(selected, deps, eff);
  return {
    id: randomUUID(), kind: 'scheduled', generatedAt, entries,
    markdown: formatBriefingMarkdown(entries, generatedAt, 'scheduled'),
    stats: {
      inputCount: items.length, prefilteredCount, scoredCount: evals.length, passedCount,
      clusterCount: clusters.length, publishedCount: entries.length, interestCount: interest.length, globalCount: global.length,
    },
  };
}
