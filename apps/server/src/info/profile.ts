import type { DocStore } from '@kero/core';
import { canonicalizeUrl, toSafeHttpUrl } from './ingest.ts';
import type { InfoFeedItem, InfoProfile, InfoTopic } from './types.ts';

export const INFO_PROFILE_DOC = 'INFO.md';
export const DEFAULT_MAX_AGE_DAYS = 1;
export const DEFAULT_INFO_PROFILE_MD = '# Info 配置\n';

const cleanLine = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const isAgeHeading = (h: string) => /时效|天数|window|age|days?/i.test(h);

export function parseInfoProfileMarkdown(markdown: string): InfoProfile {
  const topics: { name: string; feeds: InfoFeedItem[]; seen: Set<string> }[] = [];
  const topicByName = new Map<string, { name: string; feeds: InfoFeedItem[]; seen: Set<string> }>();
  let maxAgeDays = DEFAULT_MAX_AGE_DAYS;
  let section: 'none' | 'age' | 'topic' = 'none';
  let current: { name: string; feeds: InfoFeedItem[]; seen: Set<string> } | null = null;

  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    const h = /^##\s+(.+)$/.exec(trimmed)?.[1];
    if (h) {
      if (isAgeHeading(h)) { section = 'age'; current = null; }
      else {
        const name = cleanLine(h, 40);
        if (!name) { section = 'none'; current = null; continue; }
        const key = name.toLowerCase();
        let t = topicByName.get(key);
        if (!t) { t = { name, feeds: [], seen: new Set() }; topicByName.set(key, t); topics.push(t); }
        current = t;
        section = 'topic';
      }
      continue;
    }
    if (!trimmed) continue;
    if (section === 'age') {
      const m = /(\d+)/.exec(trimmed);
      if (m) maxAgeDays = Math.min(365, Math.max(0, Number(m[1])));
    } else if (section === 'topic' && current) {
      const cb = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
      const listRaw = cb?.[2] ?? /^[-*]\s+(.+)$/.exec(trimmed)?.[1];
      if (!listRaw) continue;
      const parts = listRaw.split(/\s*[|｜]\s*/);
      const rawUrl = parts.length >= 2 ? parts.slice(1).join('|').trim() : parts[0]!.trim();
      const url = toSafeHttpUrl(rawUrl);
      if (!url) continue;
      const key = canonicalizeUrl(url);
      if (current.seen.has(key)) continue;
      current.seen.add(key);
      const name = cleanLine(parts.length >= 2 ? parts[0]! : new URL(url).hostname, 60) || new URL(url).hostname;
      current.feeds.push({ name, url, enabled: cb ? cb[1]!.toLowerCase() === 'x' : true });
    }
  }
  return {
    topics: topics.map((t): InfoTopic => ({ name: t.name, feeds: t.feeds })),
    maxAgeDays,
    raw: markdown,
  };
}

export async function loadInfoProfile(docs: DocStore, docName = INFO_PROFILE_DOC): Promise<InfoProfile> {
  const raw = await docs.read(docName);
  return parseInfoProfileMarkdown(raw || DEFAULT_INFO_PROFILE_MD);
}
