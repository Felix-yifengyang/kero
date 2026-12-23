import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type MemoryKind = 'preference' | 'fact' | 'goal' | 'tentative' | 'conflict';

export interface MemoryEntry {
  readonly id: string;
  readonly kind: MemoryKind;
  readonly text: string;
}

const SECTION_ORDER: readonly MemoryKind[] = [
  'preference',
  'fact',
  'goal',
  'tentative',
  'conflict',
];

const KIND_TO_TITLE: Record<MemoryKind, string> = {
  preference: '偏好',
  fact: '事实',
  goal: '目标',
  tentative: '待确认',
  conflict: '冲突',
};

const TITLE_TO_KIND = new Map<string, MemoryKind>([
  ['偏好', 'preference'],
  ['事实', 'fact'],
  ['目标', 'goal'],
  ['待确认', 'tentative'],
  ['冲突', 'conflict'],
]);

function nextIdFromEntries(entries: readonly MemoryEntry[]): string {
  let max = 0;
  for (const entry of entries) {
    const match = /^m(\d+)$/.exec(entry.id);
    if (!match) continue;
    const num = Number(match[1]);
    if (num > max) max = num;
  }
  return `m${max + 1}`;
}

export function createMemoryId(entries: readonly MemoryEntry[]): string {
  return nextIdFromEntries(entries);
}

export function parseMemoryMarkdown(content: string): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  const usedIds = new Set<string>();
  let currentKind: MemoryKind = 'fact';
  const unkeyed: Array<{ kind: MemoryKind; text: string }> = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      const mapped = TITLE_TO_KIND.get(heading[1]!.trim());
      if (mapped) currentKind = mapped;
      continue;
    }

    const withId = /^-\s+\[(m\d+)\]\s+(.+)$/.exec(line);
    if (withId) {
      const id = withId[1]!;
      const text = withId[2]!.trim();
      if (!text || usedIds.has(id)) continue;
      usedIds.add(id);
      entries.push({ id, kind: currentKind, text });
      continue;
    }

    const plain = /^-\s+(.+)$/.exec(line);
    if (plain) {
      const text = plain[1]!.trim();
      if (text) unkeyed.push({ kind: currentKind, text });
    }
  }

  for (const item of unkeyed) {
    const id = nextIdFromEntries(entries);
    entries.push({ id, kind: item.kind, text: item.text });
  }

  return entries;
}

export function formatMemoryMarkdown(entries: readonly MemoryEntry[]): string {
  const groups = new Map<MemoryKind, MemoryEntry[]>();
  for (const kind of SECTION_ORDER) {
    groups.set(kind, []);
  }
  for (const entry of entries) {
    groups.get(entry.kind)?.push(entry);
  }

  const lines: string[] = ['# 记忆'];
  for (const kind of SECTION_ORDER) {
    const items = groups.get(kind);
    if (!items || items.length === 0) continue;
    lines.push('', `## ${KIND_TO_TITLE[kind]}`);
    for (const item of items) {
      lines.push(`- [${item.id}] ${item.text}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export async function loadMemoryEntries(filePath: string): Promise<MemoryEntry[]> {
  try {
    const content = await readFile(filePath, 'utf8');
    return parseMemoryMarkdown(content);
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === 'ENOENT'
    ) {
      return [];
    }
    throw err;
  }
}

export async function saveMemoryEntries(
  filePath: string,
  entries: readonly MemoryEntry[],
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, formatMemoryMarkdown(entries), 'utf8');
}
