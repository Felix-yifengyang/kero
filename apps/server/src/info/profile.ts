import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { InfoProfile, InfoTagItem } from './types.ts';

export const MAX_INFO_PROFILE_BYTES = 32 * 1024;
export const DEFAULT_INFO_PROFILE_MD = [
  '# Info 偏好',
  '',
  '## 关注标签',
  '',
  '## 屏蔽 / 不看',
  '',
  '## 补充说明',
  '',
].join('\n');

const cleanLine = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
const cleanNotes = (s: string) =>
  s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/^([ \t]*)##(\s+)/gm, '$1###$2').trim().slice(0, 2000).trim();

const classify = (h: string): 'tags' | 'blocked' | 'notes' | 'other' =>
  /关注|标签|topics?|tags?/i.test(h) ? 'tags' : /屏蔽|不看|雷区|block|mute/i.test(h) ? 'blocked' : /补充|说明|备注|notes?/i.test(h) ? 'notes' : 'other';

export function parseInfoProfileMarkdown(markdown: string): InfoProfile {
  const tags: InfoTagItem[] = [];
  const blocked: string[] = [];
  const seenTags = new Set<string>();
  const seenBlocked = new Set<string>();
  const noteLines: string[] = [];
  let section: 'none' | 'tags' | 'blocked' | 'notes' | 'other' = 'none';

  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    const h = /^##\s+(.+)$/.exec(trimmed)?.[1];
    if (h) {
      const next = classify(h);
      if (section === 'notes' && next === 'other') { noteLines.push(line); continue; }
      section = next;
      continue;
    }
    if (section === 'notes') { noteLines.push(line); continue; }
    if (!trimmed) continue;
    if (section === 'tags') {
      const cb = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
      const raw = cb?.[2] ?? /^[-*]\s+(.+)$/.exec(trimmed)?.[1];
      const name = raw ? cleanLine(raw, 40) : '';
      if (name && !seenTags.has(name.toLowerCase())) {
        seenTags.add(name.toLowerCase());
        tags.push({ name, enabled: cb ? cb[1]!.toLowerCase() === 'x' : true });
      }
    } else if (section === 'blocked' && !/^[-*]\s+\[\s\]\s+/.test(trimmed)) {
      const raw = /^[-*]\s+(?:\[[xX]\]\s+)?(.+)$/.exec(trimmed)?.[1];
      const kw = raw ? cleanLine(raw, 60) : '';
      if (kw && !seenBlocked.has(kw.toLowerCase())) { seenBlocked.add(kw.toLowerCase()); blocked.push(kw); }
    }
  }
  return { tags, blocked, notes: cleanNotes(noteLines.join('\n')), raw: markdown };
}

export function serializeInfoProfileMarkdown(p: { readonly tags: readonly InfoTagItem[]; readonly blocked: readonly string[]; readonly notes: string }): string {
  const seenT = new Set<string>();
  const seenB = new Set<string>();
  const lines = ['# Info 偏好', '', '## 关注标签'];
  for (const t of p.tags) {
    const name = cleanLine(t.name, 40);
    if (name && !seenT.has(name.toLowerCase())) { seenT.add(name.toLowerCase()); lines.push(`- [${t.enabled ? 'x' : ' '}] ${name}`); }
  }
  lines.push('', '## 屏蔽 / 不看');
  for (const b of p.blocked) {
    const kw = cleanLine(b, 60);
    if (kw && !seenB.has(kw.toLowerCase())) { seenB.add(kw.toLowerCase()); lines.push(`- ${kw}`); }
  }
  const notes = cleanNotes(p.notes);
  lines.push('', '## 补充说明', ...(notes ? [notes] : []));
  return `${lines.join('\n')}\n`;
}

export const hasActiveProfileInterests = (p: InfoProfile | undefined): boolean =>
  Boolean(p && (p.tags.some((t) => t.enabled) || p.notes.trim().length > 0));

export function formatProfileContext(p: InfoProfile | undefined): string {
  if (!p) return '';
  const enabled = p.tags.filter((t) => t.enabled).map((t) => t.name);
  const parts = [
    enabled.length ? `关注标签：${enabled.join('、')}` : '',
    p.blocked.length ? `屏蔽/不看：${p.blocked.join('、')}` : '',
    p.notes ? `补充说明：${p.notes}` : '',
  ].filter(Boolean);
  return parts.join('\n').slice(0, 1200);
}

export async function loadInfoProfile(filePath: string): Promise<InfoProfile> {
  try {
    return parseInfoProfileMarkdown(await readFile(filePath, 'utf8'));
  } catch (err: unknown) {
    if ((err as { code?: unknown } | null)?.code === 'ENOENT') return parseInfoProfileMarkdown(DEFAULT_INFO_PROFILE_MD);
    throw err;
  }
}

export async function saveInfoProfile(filePath: string, content: string): Promise<InfoProfile> {
  if (Buffer.byteLength(content, 'utf8') > MAX_INFO_PROFILE_BYTES) throw new Error('INFO.md 超过 32KB 限制');
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
  return parseInfoProfileMarkdown(content);
}
