import type { JudgeProvider, JudgeQuestion } from '@kero/shared';
import { loadMemoryEntries, type MemoryEntry } from './memory-file.ts';

const MAX_CANDIDATES = 20;
const MAX_SELECTED = 8;
const FALLBACK_OTHER_LIMIT = 12;
const NEED_MEMORY_THRESHOLD = 0.45;
const RELEVANCE_SCORE_THRESHOLD = 1.0;

export interface RetrievedMemory {
  /** 常驻偏好（几乎不变，可放 system 稳定前缀吃缓存） */
  readonly pinned: string;
  /** 按当前问题动态筛选的其余记忆（每轮可能变，放尾部动态区） */
  readonly relevant: string;
}

function formatEntries(title: string, entries: readonly MemoryEntry[]): string {
  if (entries.length === 0) return '';
  const lines = entries.map((entry) => `- [${entry.id}] (${entry.kind}) ${entry.text}`);
  return `${title}\n${lines.join('\n')}`;
}

/** 检索门（Retrieval Gate）：拆出常驻偏好与按需动态记忆，判断模型失败时安全降级。 */
export async function runRetrievalGateSplit(
  judge: JudgeProvider,
  filePath: string,
  userMessage: string,
): Promise<RetrievedMemory> {
  const entries = await loadMemoryEntries(filePath);
  if (entries.length === 0) return { pinned: '', relevant: '' };

  const preferences = entries.filter((entry) => entry.kind === 'preference');
  const others = entries.filter((entry) => entry.kind !== 'preference').slice(-MAX_CANDIDATES);
  const pinned = formatEntries('常驻偏好：', preferences);

  if (others.length === 0) {
    return { pinned, relevant: '' };
  }

  const questions: Record<string, JudgeQuestion> = {
    need_memory: {
      type: 'noul',
      instructions: '回答当前这条用户消息时，是否需要参考历史记忆（事实、目标、待确认、冲突）？',
    },
  };
  for (const entry of others) {
    questions[`rel_${entry.id}`] = {
      type: 'score',
      instructions: `记忆 [${entry.id}] "${entry.text}" 与回答当前用户消息有多相关？`,
      criteria: ['无关', '可能相关', '直接相关'],
    };
  }

  try {
    const answers = await judge.judge({ user_message: userMessage }, questions);
    const needAns = answers['need_memory'];
    if (needAns?.type === 'noul' && needAns.noul < NEED_MEMORY_THRESHOLD) {
      return { pinned, relevant: '' };
    }

    const scored: Array<{ entry: MemoryEntry; score: number }> = [];
    for (const entry of others) {
      const ans = answers[`rel_${entry.id}`];
      if (ans?.type === 'score' && ans.score >= RELEVANCE_SCORE_THRESHOLD) {
        scored.push({ entry, score: ans.score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    const selected = scored.slice(0, MAX_SELECTED).map((item) => item.entry);
    return { pinned, relevant: formatEntries('相关记忆：', selected) };
  } catch (err: unknown) {
    console.error('[kero-memory] retrieval fallback:', err instanceof Error ? err.message : String(err));
    return { pinned, relevant: formatEntries('相关记忆：', others.slice(-FALLBACK_OTHER_LIMIT)) };
  }
}

export async function runRetrievalGate(
  judge: JudgeProvider,
  filePath: string,
  userMessage: string,
): Promise<string> {
  const { pinned, relevant } = await runRetrievalGateSplit(judge, filePath, userMessage);
  return [pinned, relevant].filter(Boolean).join('\n\n');
}
