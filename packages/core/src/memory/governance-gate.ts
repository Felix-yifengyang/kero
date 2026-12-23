import type { JudgeProvider } from '@kero/shared';
import type { EventBus } from '../event-bus.ts';
import {
  createMemoryId,
  loadMemoryEntries,
  type MemoryEntry,
  saveMemoryEntries,
} from './memory-file.ts';
import type { MemoryCandidate } from './perception-gate.ts';

export type GovernanceAction = 'add' | 'update' | 'merge' | 'conflict' | 'skip';

const MAX_EXISTING_FOR_JUDGE = 30;
const UPDATE_CONFIDENCE_THRESHOLD = 0.65;
const MEMORY_UPDATED = 'memory.updated';

export interface GovernanceResult {
  readonly action: GovernanceAction;
  readonly entryId?: string;
  readonly targetId?: string;
}

/** 治理门（Governance Gate）：对照已有记忆决定新增/更新/合并/冲突标注/跳过，写入 MEMORY.md 并记审计事件。 */
export async function runGovernanceGate(
  judge: JudgeProvider,
  bus: EventBus,
  filePath: string,
  candidate: MemoryCandidate,
): Promise<GovernanceResult> {
  const existing = await loadMemoryEntries(filePath);

  if (existing.length === 0) {
    const newEntry: MemoryEntry = {
      id: 'm1',
      kind: candidate.kind,
      text: candidate.text,
    };
    await saveMemoryEntries(filePath, [newEntry]);
    await emitUpdated(bus, candidate, 'add', newEntry.id);
    return { action: 'add', entryId: newEntry.id };
  }

  const recentExisting = existing.slice(-MAX_EXISTING_FOR_JUDGE);
  const targetCriteria: Record<string, string | null> = {
    none: '不对应任何已有条目',
  };
  for (const entry of recentExisting) {
    targetCriteria[entry.id] = `[${entry.kind}] ${entry.text}`;
  }

  const answers = await judge.judge(
    {
      candidate: { kind: candidate.kind, text: candidate.text },
      existing: recentExisting,
    },
    {
      action: {
        type: 'choice',
        instructions: '对比候选记忆与已有记忆，应采取什么动作？',
        criteria: {
          add: '全新信息，与已有条目无关，新增一条。',
          update: '明确取代了某条旧信息（例如偏好或环境已变更）。',
          merge: '对某条已有信息的补充细节，不矛盾，合并到该条。',
          conflict: '与某条已有信息矛盾且无法确认谁为准，保留旧条并标注冲突。',
          skip: '已被已有记忆完整覆盖，无需写入。',
        },
      },
      target: {
        type: 'choice',
        instructions: '如果是 update/merge/conflict/skip，对应哪一条已有记忆？否则选 none。',
        criteria: targetCriteria,
      },
    },
  );

  const actionAns = answers['action'];
  const targetAns = answers['target'];
  if (actionAns?.type !== 'choice' || targetAns?.type !== 'choice') {
    return { action: 'skip' };
  }

  const rawAction = actionAns.choice;
  if (rawAction === 'skip') {
    return { action: 'skip' };
  }

  let action: GovernanceAction =
    rawAction === 'add' ||
    rawAction === 'update' ||
    rawAction === 'merge' ||
    rawAction === 'conflict'
      ? rawAction
      : 'add';

  const targetId = targetAns.choice !== 'none' ? targetAns.choice : undefined;
  const targetIndex =
    targetId !== undefined ? existing.findIndex((entry) => entry.id === targetId) : -1;

  // 若目标不存在，回退为新增。
  if (action !== 'add' && targetIndex === -1) {
    action = 'add';
  }

  // 更新置信度不足时改为冲突标注，避免覆盖旧事实。
  if (action === 'update' && actionAns.confidence < UPDATE_CONFIDENCE_THRESHOLD) {
    action = 'conflict';
  }

  const nextEntries = [...existing];
  let entryId: string | undefined;

  if (action === 'add') {
    const newId = createMemoryId(nextEntries);
    nextEntries.push({ id: newId, kind: candidate.kind, text: candidate.text });
    entryId = newId;
  } else if (action === 'update') {
    const prev = nextEntries[targetIndex]!;
    nextEntries[targetIndex] = {
      id: prev.id,
      kind: candidate.kind,
      text: candidate.text,
    };
    entryId = prev.id;
  } else if (action === 'merge') {
    const prev = nextEntries[targetIndex]!;
    if (prev.text.includes(candidate.text)) {
      return { action: 'skip', targetId: prev.id };
    }
    nextEntries[targetIndex] = {
      id: prev.id,
      kind: prev.kind,
      text: `${prev.text}；${candidate.text}`,
    };
    entryId = prev.id;
  } else if (action === 'conflict') {
    const prev = nextEntries[targetIndex]!;
    const newId = createMemoryId(nextEntries);
    nextEntries.push({
      id: newId,
      kind: 'conflict',
      text: `${candidate.text}（与 ${prev.id} 待确认）`,
    });
    entryId = newId;
  }

  await saveMemoryEntries(filePath, nextEntries);
  await emitUpdated(bus, candidate, action, entryId, targetId);
  return {
    action,
    ...(entryId !== undefined ? { entryId } : {}),
    ...(targetId !== undefined ? { targetId } : {}),
  };
}

async function emitUpdated(
  bus: EventBus,
  candidate: MemoryCandidate,
  action: GovernanceAction,
  entryId?: string,
  targetId?: string,
): Promise<void> {
  await bus.emit({
    type: MEMORY_UPDATED,
    source: 'kero-memory',
    cause: candidate.causeEventId,
    data: {
      action,
      kind: candidate.kind,
      ...(entryId !== undefined ? { entryId } : {}),
      ...(targetId !== undefined ? { targetId } : {}),
      text: candidate.text,
      noul: candidate.noul,
      confidence: candidate.confidence,
    },
  });
}
