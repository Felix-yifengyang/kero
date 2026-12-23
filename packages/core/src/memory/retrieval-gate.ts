import type { JudgeProvider, JudgeQuestion } from '@kero/shared';
import { loadMemoryEntries, type MemoryEntry } from './memory-file.ts';

export interface RetrievedMemory {
  readonly pinned: string;
  readonly relevant: string;
}

const format = (title: string, items: readonly MemoryEntry[]) =>
  items.length ? `${title}\n${items.map((e) => `- [${e.id}] (${e.kind}) ${e.text}`).join('\n')}` : '';

/** 检索门（Retrieval Gate）：拆出常驻偏好与按需动态记忆，异常时安全降级。 */
export async function runRetrievalGateSplit(
  judge: JudgeProvider,
  filePath: string,
  userMessage: string,
): Promise<RetrievedMemory> {
  const entries = await loadMemoryEntries(filePath);
  if (!entries.length) return { pinned: '', relevant: '' };

  const prefs = entries.filter((e) => e.kind === 'preference');
  const others = entries.filter((e) => e.kind !== 'preference').slice(-20);
  const pinned = format('常驻偏好：', prefs);
  if (!others.length) return { pinned, relevant: '' };

  const questions: Record<string, JudgeQuestion> = {
    need: { type: 'noul', instructions: '回答当前消息是否需要参考历史记忆（事实/目标/待确认/冲突）？' },
  };
  for (const e of others) {
    questions[`rel_${e.id}`] = {
      type: 'score',
      instructions: `记忆 [${e.id}] "${e.text}" 与回答当前消息有多相关？`,
      criteria: ['无关', '可能相关', '直接相关'],
    };
  }

  try {
    const ans = await judge.judge({ user_message: userMessage }, questions);
    const need = ans['need'];
    if (need?.type === 'noul' && need.noul < 0.45) return { pinned, relevant: '' };
    const picked = others
      .flatMap((e) => {
        const s = ans[`rel_${e.id}`];
        return s?.type === 'score' && s.score >= 1 ? [{ e, score: s.score }] : [];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((x) => x.e);
    return { pinned, relevant: format('相关记忆：', picked) };
  } catch (err: unknown) {
    console.error('[kero-memory] retrieval fallback:', err instanceof Error ? err.message : String(err));
    return { pinned, relevant: format('相关记忆：', others.slice(-12)) };
  }
}
