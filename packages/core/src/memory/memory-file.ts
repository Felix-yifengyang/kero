import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type MemoryKind = 'preference' | 'fact' | 'goal' | 'tentative' | 'conflict';

export interface MemoryEntry {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
}

const SECTIONS: readonly [MemoryKind, string][] = [
  ['preference', '偏好'],
  ['fact', '事实'],
  ['goal', '目标'],
  ['tentative', '待确认'],
  ['conflict', '冲突'],
];
const TITLE_TO_KIND = new Map(SECTIONS.map(([k, title]) => [title, k]));

export function createMemoryId(entries: readonly MemoryEntry[]): string {
  let max = 0;
  for (const e of entries) {
    const m = /^m(\d+)$/.exec(e.id);
    if (m && Number(m[1]) > max) max = Number(m[1]);
  }
  return `m${max + 1}`;
}

export function parseMemoryMarkdown(content: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  const used = new Set<string>();
  const unkeyed: Array<{ kind: MemoryKind; text: string }> = [];
  let kind: MemoryKind = 'fact';

  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^##\s+(.+)$/.exec(line);
    if (h) {
      kind = TITLE_TO_KIND.get(h[1]!.trim()) ?? kind;
      continue;
    }
    const idLine = /^-\s+\[(m\d+)\]\s+(.+)$/.exec(line);
    if (idLine && !used.has(idLine[1]!)) {
      used.add(idLine[1]!);
      entries.push({ id: idLine[1]!, kind, text: idLine[2]!.trim() });
      continue;
    }
    const plain = /^-\s+(.+)$/.exec(line);
    if (plain?.[1]?.trim()) unkeyed.push({ kind, text: plain[1].trim() });
  }

  for (const item of unkeyed) entries.push({ id: createMemoryId(entries), ...item });
  return entries;
}

export function formatMemoryMarkdown(entries: readonly MemoryEntry[]): string {
  const lines: string[] = ['# 记忆'];
  for (const [kind, title] of SECTIONS) {
    const items = entries.filter((e) => e.kind === kind);
    if (!items.length) continue;
    lines.push('', `## ${title}`, ...items.map((e) => `- [${e.id}] ${e.text}`));
  }
  return `${lines.join('\n')}\n`;
}

export async function loadMemoryEntries(filePath: string): Promise<MemoryEntry[]> {
  try {
    return parseMemoryMarkdown(await readFile(filePath, 'utf8'));
  } catch (err: unknown) {
    if ((err as { code?: unknown } | null)?.code === 'ENOENT') return [];
    throw err;
  }
}

export async function saveMemoryEntries(filePath: string, entries: readonly MemoryEntry[]): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, formatMemoryMarkdown(entries), 'utf8');
}
