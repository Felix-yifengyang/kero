import { createHash } from 'node:crypto';
import type { InfoSource, IngestResult, RawInfoItem, SourceFetchError } from './types.ts';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;
export interface IngestOptions {
  readonly fetchImpl?: FetchLike;
  readonly githubToken?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly now?: number;
  readonly concurrency?: number;
}

const TRACKING = new Set(['fbclid', 'gclid', 'spm', 'from', 'ref', 'ref_src', 'mc_cid', 'mc_eid', 'si']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

export const isValidGithubRepo = (repo: string): boolean => {
  if (!REPO_RE.test(repo)) return false;
  const [owner, name] = repo.split('/');
  return Boolean(owner && name && owner !== '.' && owner !== '..' && name !== '.' && name !== '..');
};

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

const stripHtml = (s: string) =>
  decodeEntities(s.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<\/?[a-zA-Z][^>]*>/g, ' '))
    .replace(/\s+/g, ' ').trim();

const unwrapText = (raw: string, isHtml: boolean) => {
  const cdata = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<!--[\s\S]*?-->/g, ' ');
  return isHtml ? stripHtml(cdata) : decodeEntities(cdata).replace(/\s+/g, ' ').trim();
};

const parseTs = (raw: unknown, fallback: number): number => {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === 'string' && raw.trim()) { const t = Date.parse(raw.trim()); if (Number.isFinite(t)) return t; }
  return fallback;
};

const readTag = (block: string, names: readonly string[]): string | undefined => {
  for (const name of names) {
    const m = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${name}>`, 'i').exec(block);
    if (m?.[1] !== undefined) return m[1];
  }
  return undefined;
};

export function parseFeedXml(xml: string, source: { readonly id: string; readonly name: string; readonly limit?: number; readonly baseUrl?: string }, now: number): RawInfoItem[] {
  const limit = Math.max(0, Math.min(100, Math.floor(source.limit ?? 30)));
  if (limit === 0) return [];
  const feedBase = /xml:base\s*=\s*["']([^"']+)["']/i.exec(xml.slice(0, 2048))?.[1] ?? source.baseUrl;
  const blocks = [...xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?\1>/gi)];
  const out: RawInfoItem[] = [];

  for (const match of blocks) {
    if (out.length >= limit) break;
    const block = match[2] ?? '';
    const rawTitle = readTag(block, ['title']);
    const title = rawTitle ? unwrapText(rawTitle, rawTitle.includes('<![CDATA[')) : '';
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
    const rawAuthor = readTag(block, ['creator', 'author']);
    const author = rawAuthor ? unwrapText(readTag(rawAuthor, ['name']) ?? rawAuthor, false).slice(0, 80) : undefined;
    const tags = [...new Set([
      ...[...block.matchAll(/<(?:[a-zA-Z0-9_-]+:)?category[^>]*\bterm\s*=\s*["']([^"']+)["']/gi)].map((m) => decodeEntities(m[1]!).trim()),
      ...[...block.matchAll(/<(?:[a-zA-Z0-9_-]+:)?category[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?category>/gi)].map((m) => unwrapText(m[1]!, false)),
    ].filter(Boolean))].slice(0, 8);

    out.push({
      id: makeItemId(source.id, canonicalUrl), sourceId: source.id, sourceName: source.name,
      title, url, canonicalUrl, publishedAt: parseTs(readTag(block, ['pubDate', 'published', 'updated', 'date']), now), fetchedAt: now,
      ...(summary ? { summary } : {}), ...(author ? { author } : {}), ...(tags.length ? { tags } : {}),
    });
  }
  return out;
}

async function fetchText(url: string, init: RequestInit, opt: IngestOptions): Promise<string> {
  if (!toSafeHttpUrl(url)) throw new Error(`非法协议或地址：${url}`);
  const timeoutMs = opt.timeoutMs && Number.isFinite(opt.timeoutMs) && opt.timeoutMs > 0 ? opt.timeoutMs : 15_000;
  const maxBytes = opt.maxResponseBytes && Number.isFinite(opt.maxResponseBytes) && opt.maxResponseBytes > 0 ? opt.maxResponseBytes : 2 * 1024 * 1024;
  const res = await (opt.fetchImpl ?? fetch)(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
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

export async function runPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const n = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 4, items.length || 1));
  const out = new Array<R>(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]!); } }));
  return out;
}

export async function fetchSource(source: InfoSource, opt: IngestOptions = {}): Promise<RawInfoItem[]> {
  const now = opt.now && Number.isFinite(opt.now) ? opt.now : Date.now();
  const limit = Math.max(0, Math.min(100, Math.floor(source.limit ?? (source.kind === 'github-releases' ? 10 : 20))));
  if (limit === 0) return [];

  if (source.kind === 'rss') {
    return parseFeedXml(await fetchText(source.url, { headers: { Accept: 'application/rss+xml, application/atom+xml, text/xml' } }, opt), { id: source.id, name: source.name, limit, baseUrl: source.url }, now);
  }
  if (source.kind === 'hn') {
    const base = (source.apiBase ?? 'https://hacker-news.firebaseio.com/v0').replace(/\/+$/, '');
    const ids = (JSON.parse(await fetchText(`${base}/${source.feed ?? 'top'}stories.json`, {}, opt)) as unknown[])
      .filter((v): v is number => typeof v === 'number').slice(0, limit);
    const settled = await runPool(ids, opt.concurrency ?? 6, async (id) => {
      try { return JSON.parse(await fetchText(`${base}/item/${id}.json`, {}, opt)) as Record<string, unknown>; } catch { return null; }
    });
    if (ids.length > 0 && settled.every((x) => x === null)) throw new Error('HN 条目抓取全部失败');
    return settled.flatMap((r) => {
      if (!r || r['deleted'] || r['dead'] || r['type'] !== 'story' || typeof r['title'] !== 'string' || !r['title'].trim()) return [];
      const url = toSafeHttpUrl(r['url']) ?? `https://news.ycombinator.com/item?id=${String(r['id'])}`;
      const canonicalUrl = canonicalizeUrl(url);
      const summary = typeof r['text'] === 'string' ? stripHtml(r['text']).slice(0, 600) : undefined;
      return [{ id: makeItemId(source.id, canonicalUrl), sourceId: source.id, sourceName: source.name, title: r['title'].trim(), url, canonicalUrl, publishedAt: parseTs(r['time'], now), fetchedAt: now, ...(summary ? { summary } : {}), ...(typeof r['by'] === 'string' ? { author: r['by'] } : {}) }];
    });
  }
  if (source.kind === 'github-releases') {
    if (!isValidGithubRepo(source.repo)) throw new Error(`无效仓库名：${source.repo}`);
    const base = (source.apiBase ?? 'https://api.github.com').replace(/\/+$/, '');
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', ...(opt.githubToken ? { Authorization: `Bearer ${opt.githubToken}` } : {}) };
    const list = JSON.parse(await fetchText(`${base}/repos/${source.repo}/releases?per_page=${Math.min(limit, 100)}`, { headers }, opt)) as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((raw) => {
      const r = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : null;
      if (!r || r['draft'] === true) return [];
      const url = toSafeHttpUrl(r['html_url']);
      const label = (typeof r['name'] === 'string' && r['name'].trim()) || (typeof r['tag_name'] === 'string' && r['tag_name'].trim());
      if (!url || !label) return [];
      const canonicalUrl = canonicalizeUrl(url);
      const title = label.toLowerCase().includes(source.repo.split('/')[1]!.toLowerCase()) ? label : `${source.repo} ${label}`;
      const summary = typeof r['body'] === 'string' ? r['body'].replace(/\s+/g, ' ').trim().slice(0, 600) : undefined;
      const author = typeof (r['author'] as Record<string, unknown> | undefined)?.['login'] === 'string' ? String((r['author'] as Record<string, unknown>)['login']) : undefined;
      return [{ id: makeItemId(source.id, canonicalUrl), sourceId: source.id, sourceName: source.name, title, url, canonicalUrl, publishedAt: parseTs(r['published_at'] ?? r['created_at'], now), fetchedAt: now, ...(summary ? { summary } : {}), ...(author ? { author } : {}) }];
    }).slice(0, limit);
  }
  const parsed: unknown = JSON.parse(await fetchText(source.url, { headers: { Accept: 'application/json' } }, opt));
  let node: unknown = parsed;
  if (source.itemsPath?.trim()) {
    for (const seg of source.itemsPath.trim().split('.').map((x) => x.trim()).filter(Boolean)) {
      if (FORBIDDEN_KEYS.has(seg) || typeof node !== 'object' || node === null || !Object.hasOwn(node, seg)) { node = []; break; }
      node = (node as Record<string, unknown>)[seg];
    }
  } else if (typeof node === 'object' && node !== null && !Array.isArray(node)) {
    const rec = node as Record<string, unknown>;
    node = Array.isArray(rec['items']) ? rec['items'] : Array.isArray(rec['data']) ? rec['data'] : [];
  }
  if (!Array.isArray(node)) return [];
  return node.flatMap((raw) => {
    const r = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : null;
    const title = typeof r?.['title'] === 'string' ? r['title'].trim() : typeof r?.['name'] === 'string' ? r['name'].trim() : '';
    const url = toSafeHttpUrl(r?.['url'] ?? r?.['link'] ?? r?.['html_url'], source.url);
    if (!title || !url) return [];
    const canonicalUrl = canonicalizeUrl(url);
    const rawSummary = r?.['summary'] ?? r?.['description'] ?? r?.['content'];
    const summary = typeof rawSummary === 'string' ? stripHtml(rawSummary).slice(0, 600) : undefined;
    const tags = Array.isArray(r?.['tags']) ? r['tags'].filter((t): t is string => typeof t === 'string' && Boolean(t.trim())).slice(0, 8) : undefined;
    return [{ id: makeItemId(source.id, canonicalUrl), sourceId: source.id, sourceName: source.name, title, url, canonicalUrl, publishedAt: parseTs(r?.['publishedAt'] ?? r?.['published_at'] ?? r?.['date'] ?? r?.['ts'], now), fetchedAt: now, ...(summary ? { summary } : {}), ...(typeof r?.['author'] === 'string' ? { author: r['author'] } : {}), ...(tags?.length ? { tags } : {}) }];
  }).slice(0, limit);
}

export async function ingestSources(sources: readonly InfoSource[], opt: IngestOptions = {}): Promise<IngestResult> {
  const active = sources.filter((s) => s.enabled !== false);
  const errors: SourceFetchError[] = [];
  const batches = await runPool(active, opt.concurrency ?? 4, async (source) => {
    try { return await fetchSource(source, opt); } catch (err: unknown) {
      errors.push({ sourceId: source.id, sourceName: source.name, error: err instanceof Error ? err.message : String(err) });
      return [] as RawInfoItem[];
    }
  });
  const dedup = new Map<string, RawInfoItem>();
  let totalFetched = 0;
  for (const list of batches) {
    for (const item of list) {
      totalFetched++;
      const k = `${item.sourceId}\0${item.canonicalUrl}`;
      const prev = dedup.get(k);
      if (!prev || (item.summary?.length ?? 0) > (prev.summary?.length ?? 0)) dedup.set(k, item);
    }
  }
  const items = [...dedup.values()];
  return { items, totalFetched, dedupedCount: totalFetched - items.length, errors };
}
