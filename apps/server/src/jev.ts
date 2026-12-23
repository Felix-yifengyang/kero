import type { JudgeAnswer, JudgeProvider, JudgeQuestion } from '@kero/shared';

export interface JevJudgeOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs?: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseAnswer(raw: unknown): JudgeAnswer | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r['type'] === 'noul' && isNum(r['noul'])) return { type: 'noul', noul: r['noul'] };
  if (r['type'] === 'choice' && typeof r['choice'] === 'string' && isNum(r['confidence'])) {
    const probabilities: Record<string, number> = {};
    if (typeof r['probabilities'] === 'object' && r['probabilities'] !== null && !Array.isArray(r['probabilities'])) {
      for (const [k, v] of Object.entries(r['probabilities'] as Record<string, unknown>)) {
        if (isNum(v)) probabilities[k] = v;
      }
    }
    return { type: 'choice', choice: r['choice'], probabilities, confidence: r['confidence'] };
  }
  if (r['type'] === 'score' && isNum(r['score']) && isNum(r['confidence'])) {
    const probabilities = Array.isArray(r['probabilities']) ? r['probabilities'].filter(isNum) : [];
    return { type: 'score', score: r['score'], probabilities, confidence: r['confidence'] };
  }
  return undefined;
}

/** 对接 TypeSafe Jev System One 接口（兼容 AiHubMix /v1/systemone）。 */
export function createJevJudge(options: JevJudgeOptions): JudgeProvider {
  const endpoint = `${options.baseUrl.replace(/\/$/, '')}/v1/systemone`;
  const timeoutMs = options.timeoutMs ?? 10_000;

  return {
    name: 'jev',
    async judge(state: unknown, questions: Record<string, JudgeQuestion>): Promise<Record<string, JudgeAnswer>> {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({ model: options.model, state, questions }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`Jev HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
      }
      const { answers } = (await res.json()) as { answers?: unknown };
      if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
        throw new Error('Jev 响应缺少 answers 字段');
      }
      const out: Record<string, JudgeAnswer> = {};
      for (const [k, v] of Object.entries(answers as Record<string, unknown>)) {
        const parsed = parseAnswer(v);
        if (parsed) out[k] = parsed;
      }
      return out;
    },
  };
}
