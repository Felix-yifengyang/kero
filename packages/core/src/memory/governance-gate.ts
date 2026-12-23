import type { JudgeProvider } from '@kero/shared';
import type { EventBus } from '../event-bus.ts';
import { createMemoryId, loadMemoryEntries, saveMemoryEntries } from './memory-file.ts';
import type { MemoryCandidate } from './perception-gate.ts';

export type GovernanceAction = 'add' | 'update' | 'merge' | 'conflict' | 'skip';

const ACTIONS = new Set<string>(['add', 'update', 'merge', 'conflict']);

/** 治理门（Governance Gate）：对照已有记忆决定增/改/并/冲突/跳过，写回 MEMORY.md 并记审计事件。 */
export async function runGovernanceGate(
  judge: JudgeProvider,
  bus: EventBus,
  filePath: string,
  candidate: MemoryCandidate,
): Promise<{ action: GovernanceAction; entryId?: string; targetId?: string }> {
  const existing = await loadMemoryEntries(filePath);
  const emit = (action: GovernanceAction, entryId?: string, targetId?: string) =>
    bus.emit({
      type: 'memory.updated',
      source: 'kero-memory',
      cause: candidate.causeEventId,
      data: {
        action,
        kind: candidate.kind,
        ...(entryId ? { entryId } : {}),
        ...(targetId ? { targetId } : {}),
        text: candidate.text,
        noul: candidate.noul,
        confidence: candidate.confidence,
      },
    });

  if (existing.length === 0) {
    await saveMemoryEntries(filePath, [{ id: 'm1', kind: candidate.kind, text: candidate.text }]);
    await emit('add', 'm1');
    return { action: 'add', entryId: 'm1' };
  }

  const recent = existing.slice(-30);
  const targetCriteria: Record<string, string | null> = { none: '不对应任何已有条目' };
  for (const e of recent) targetCriteria[e.id] = `[${e.kind}] ${e.text}`;

  const ans = await judge.judge(
    { candidate: { kind: candidate.kind, text: candidate.text }, existing: recent },
    {
      action: {
        type: 'choice',
        instructions: '对比候选记忆与已有记忆，应采取什么动作？',
        criteria: {
          add: '全新信息，新增一条',
          update: '明确取代了某条旧信息',
          merge: '对某条已有信息的补充细节，不矛盾',
          conflict: '与某条已有信息矛盾且无法确认谁为准，保留旧条并标注冲突',
          skip: '已被已有记忆完整覆盖',
        },
      },
      target: {
        type: 'choice',
        instructions: '对应哪一条已有记忆？否则选 none。',
        criteria: targetCriteria,
      },
    },
  );

  const actAns = ans['action'];
  const tgtAns = ans['target'];
  if (actAns?.type !== 'choice' || tgtAns?.type !== 'choice' || actAns.choice === 'skip') {
    return { action: 'skip' };
  }

  let action: GovernanceAction = ACTIONS.has(actAns.choice) ? (actAns.choice as GovernanceAction) : 'add';
  const targetId = tgtAns.choice !== 'none' ? tgtAns.choice : undefined;
  const idx = targetId ? existing.findIndex((e) => e.id === targetId) : -1;
  if (action !== 'add' && idx === -1) action = 'add';
  if (action === 'update' && actAns.confidence < 0.65) action = 'conflict';

  const next = [...existing];
  let entryId: string | undefined;

  if (action === 'add') {
    entryId = createMemoryId(next);
    next.push({ id: entryId, kind: candidate.kind, text: candidate.text });
  } else if (action === 'update') {
    const prev = next[idx]!;
    entryId = prev.id;
    next[idx] = { id: prev.id, kind: candidate.kind, text: candidate.text };
  } else if (action === 'merge') {
    const prev = next[idx]!;
    if (prev.text.includes(candidate.text)) return { action: 'skip', targetId: prev.id };
    entryId = prev.id;
    next[idx] = { id: prev.id, kind: prev.kind, text: `${prev.text}；${candidate.text}` };
  } else {
    entryId = createMemoryId(next);
    next.push({ id: entryId, kind: 'conflict', text: `${candidate.text}（与 ${next[idx]!.id} 待确认）` });
  }

  await saveMemoryEntries(filePath, next);
  await emit(action, entryId, targetId);
  return { action, ...(entryId ? { entryId } : {}), ...(targetId ? { targetId } : {}) };
}
