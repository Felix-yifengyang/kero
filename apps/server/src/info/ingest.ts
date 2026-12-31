import { createHash } from 'node:crypto';
import type { InfoFeedItem, RawInfoItem, SourceFetchError } from './types.ts';

const TRACKING = new Set(['fbclid', 'gclid', 'spm', 'from', 'ref', 'ref_src', 'mc_cid', 'mc_eid', 'si']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

export function toSafeHttpUrl(raw: unknown, baseUrl?: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return undefined;
  try {
    const u = baseUrl ? new URL(s, baseUrl) : new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function canonicalizeUrl(rawUrl: string): string {
  const s = rawUrl.trim();
  try {
    const u = new URL(s);
    u.hash = '';
    if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
    const kept = [...u.searchParams.entries()]
      .filter(([k]) => !k.toLowerCase().startsWith('utm_') && !TRACKING.has(k.toLowerCase()))
      .sort(([ak, av], [bk, bv]) => ak.localeCompare(bk) || av.localeCompare(bv));
    u.search = '';
    for (const [k, v] of kept) u.searchParams.append(k, v);
    while (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
    return u.toString();
  } catch {
    return s;
  }
}

export const makeItemId = (sourceId: string, canonicalUrl: string): string =>
  createHash('sha256').update(`${sourceId}\0${canonicalUrl}`).digest('hex').slice(0, 16);

export const feedSourceId = (url: string): string => `feed:${makeItemId('feed', canonicalizeUrl(url))}`;

export async function runPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const n = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 4, items.length || 1));
  const out = new Array<R>(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]!); } }));
  return out;
}

const decodeEntities = (s: string) =>
  s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code: string) => {
    const lower = code.toLowerCase();
    if (lower in ENTITIES) return ENTITIES[lower]!;
    if (lower.startsWith('#')) {
      const n = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(n) && n >= 0x20 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) return String.fromCodePoint(n);
    }
    return m;
  });

const unwrapText = (raw: string, isHtml: boolean) => {
  const cdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<!--[\s\S]*?-->/g, ' ');
  const decoded = isHtml ? decodeEntities(cdata) : cdata;
  const text = isHtml
    ? decoded.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    : decoded;
  return (isHtml ? decodeEntities(text) : text).replace(/\s+/g, ' ').trim();
};

const parseTs = (raw: string | undefined, fallback: number): number => {
  if (raw?.trim()) { const t = Date.parse(raw.trim()); if (Number.isFinite(t)) return t; }
  return fallback;
};

const extractImageUrl = (block: string, rawDesc: string | undefined, baseUrl: string | undefined): string | undefined => {
  const enc = /<(?:[a-zA-Z0-9_-]+:)?enclosure\b([^>]*)\/?>/gi;
  for (const m of block.matchAll(enc)) {
    const attrs = m[1] ?? '';
    if (!/type\s*=\s*["']image\//i.test(attrs)) continue;
    const raw = /url\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const safe = toSafeHttpUrl(raw ? decodeEntities(raw) : undefined, baseUrl);
    if (safe) return safe;
  }
  const media = /<(?:media:content|media:thumbnail)\b([^>]*)\/?>/gi;
  for (const m of block.matchAll(media)) {
    const attrs = m[1] ?? '';
    const raw = /url\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const safe = toSafeHttpUrl(raw ? decodeEntities(raw) : undefined, baseUrl);
    if (safe) return safe;
  }
  const htmlCandidates = [
    readTag(block, ['encoded', 'content']),
    rawDesc,
    readTag(block, ['summary']),
  ];
  for (const cand of htmlCandidates) {
    if (!cand) continue;
    const html = decodeEntities(cand.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
    const img = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
    const safe = toSafeHttpUrl(img ? decodeEntities(img) : undefined, baseUrl);
    if (safe) return safe;
  }
  return undefined;
};

const readTag = (block: string, names: readonly string[]): string | undefined => {
  for (const name of names) {
    const m = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${name}>`, 'i').exec(block);
    if (m?.[1] !== undefined) return m[1];
  }
  return undefined;
};

export interface FeedIngestOptions {
  readonly fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly perFeedLimit?: number;
  readonly concurrency?: number;
  readonly now?: number;
}

async function fetchText(url: string, opt: FeedIngestOptions): Promise<string> {
  if (!toSafeHttpUrl(url)) throw new Error(`非法网址：${url}`);
  const timeoutMs = opt.timeoutMs && opt.timeoutMs > 0 ? opt.timeoutMs : 15_000;
  const maxBytes = opt.maxResponseBytes && opt.maxResponseBytes > 0 ? opt.maxResponseBytes : 2 * 1024 * 1024;
  const res = await (opt.fetchImpl ?? fetch)(url, {
    headers: {
      'User-Agent': 'KeroInfoBot/1.0',
      Accept: '*/*',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > maxBytes) { await res.body?.cancel(); throw new Error('响应超过大小限制'); }
  if (!res.body) return res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((total += value.byteLength) > maxBytes) { await reader.cancel(); throw new Error('响应超过大小限制'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function parseFeedXml(xml: string, source: { readonly id: string; readonly name: string; readonly baseUrl?: string; readonly limit?: number }, now: number): RawInfoItem[] {
  const hasLimit = source.limit !== undefined && Number.isFinite(source.limit);
  const limit = hasLimit ? Math.max(0, Math.floor(source.limit!)) : Infinity;
  if (limit === 0) return [];
  const feedBase = /xml:base\s*=\s*["']([^"']+)["']/i.exec(xml.slice(0, 2048))?.[1] ?? source.baseUrl;
  const blocks = xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?\1>/gi);
  const out: RawInfoItem[] = [];
  for (const match of blocks) {
    const block = match[2] ?? '';
    const rawTitle = readTag(block, ['title']);
    const title = rawTitle ? unwrapText(rawTitle, true) : '';
    if (!title) continue;
    let rawLink = readTag(block, ['link'])?.trim();
    if (!rawLink) {
      const links = [...block.matchAll(/<(?:[a-zA-Z0-9_-]+:)?link\b([^>]*)\/?>/gi)].map((m) => m[1] ?? '');
      const pick = links.find((a) => /rel\s*=\s*["']alternate["']/i.test(a)) ?? links.find((a) => !/rel\s*=/i.test(a)) ?? links[0];
      rawLink = pick ? /href\s*=\s*["']([^"']+)["']/i.exec(pick)?.[1] : undefined;
    }
    const url = toSafeHttpUrl(rawLink ? decodeEntities(rawLink) : undefined, feedBase);
    if (!url) continue;
    const canonicalUrl = canonicalizeUrl(url);
    const rawDesc = readTag(block, ['description', 'summary', 'content', 'encoded']);
    const summary = rawDesc ? unwrapText(rawDesc, true).slice(0, 600) : undefined;
    const imageUrl = extractImageUrl(block, rawDesc, feedBase);
    const rawAuthor = readTag(block, ['creator', 'author']);
    const author = rawAuthor ? unwrapText(readTag(rawAuthor, ['name']) ?? rawAuthor, false).slice(0, 80) : undefined;
    const tags = [...new Set([
      ...[...block.matchAll(/<(?:[a-zA-Z0-9_-]+:)?category[^>]*\bterm\s*=\s*["']([^"']+)["']/gi)].map((m) => decodeEntities(m[1]!).trim()),
      ...[...block.matchAll(/<(?:[a-zA-Z0-9_-]+:)?category[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?category>/gi)].map((m) => unwrapText(m[1]!, false)),
    ].filter(Boolean))].slice(0, 8);
    out.push({
      id: makeItemId(source.id, canonicalUrl), sourceId: source.id, sourceName: source.name,
      title, url, canonicalUrl, publishedAt: parseTs(readTag(block, ['pubDate', 'published', 'updated', 'date']), now), fetchedAt: now,
      ...(summary ? { summary } : {}), ...(author ? { author } : {}), ...(imageUrl ? { imageUrl } : {}), ...(tags.length ? { tags } : {}),
    });
  }
  out.sort((a, b) => b.publishedAt - a.publishedAt);
  return hasLimit ? out.slice(0, limit) : out;
}

export async function ingestFeeds(feeds: readonly InfoFeedItem[], opt: FeedIngestOptions = {}) {
  const now = opt.now && Number.isFinite(opt.now) ? opt.now : Date.now();
  const active = feeds.filter((f) => f.enabled);
  const errors: SourceFetchError[] = [];
  const batches = await runPool(active, opt.concurrency ?? 4, async (feed) => {
    const sourceId = feedSourceId(feed.url);
    try {
      const xml = await fetchText(feed.url, opt);
      return parseFeedXml(xml, { id: sourceId, name: feed.name, baseUrl: feed.url, ...(opt.perFeedLimit !== undefined ? { limit: opt.perFeedLimit } : {}) }, now);
    } catch (err: unknown) {
      errors.push({ sourceId, sourceName: feed.name, error: err instanceof Error ? err.message : String(err) });
      return [] as RawInfoItem[];
    }
  });
  const dedup = new Map<string, RawInfoItem>();
  let totalFetched = 0;
  for (const list of batches) {
    for (const item of list) {
      totalFetched++;
      const prev = dedup.get(item.canonicalUrl);
      if (!prev || (item.summary?.length ?? 0) > (prev.summary?.length ?? 0)) dedup.set(item.canonicalUrl, item);
    }
  }
  const items = [...dedup.values()];
  return { items, totalFetched, dedupedCount: totalFetched - items.length, errors };
}
