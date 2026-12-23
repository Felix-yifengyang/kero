import type { JudgeAnswer, JudgeProvider, JudgeQuestion } from '@kero/shared';

export interface JevJudgeOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function parseAnswer(raw: unknown): JudgeAnswer | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const type = record['type'];

  if (type === 'noul' && typeof record['noul'] === 'number' && Number.isFinite(record['noul'])) {
    return { type: 'noul', noul: record['noul'] };
  }

  if (
    type === 'choice' &&
    typeof record['choice'] === 'string' &&
    typeof record['confidence'] === 'number' &&
    Number.isFinite(record['confidence'])
  ) {
    const probsRaw = record['probabilities'];
    const probabilities: Record<string, number> = {};
    if (typeof probsRaw === 'object' && probsRaw !== null && !Array.isArray(probsRaw)) {
      for (const [k, v] of Object.entries(probsRaw as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v)) probabilities[k] = v;
      }
    }
    return {
      type: 'choice',
      choice: record['choice'],
      probabilities,
      confidence: record['confidence'],
    };
  }

  if (
    type === 'score' &&
    typeof record['score'] === 'number' &&
    Number.isFinite(record['score']) &&
    typeof record['confidence'] === 'number' &&
    Number.isFinite(record['confidence'])
  ) {
    const probsRaw = record['probabilities'];
    const probabilities = Array.isArray(probsRaw)
      ? probsRaw.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : [];
    return {
      type: 'score',
      score: record['score'],
      probabilities,
      confidence: record['confidence'],
    };
  }

  return undefined;
}

/** 对接 TypeSafe Jev System One 接口（兼容 AiHubMix /v1/systemone）。 */
export function createJevJudge(options: JevJudgeOptions): JudgeProvider {
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const endpoint = `${baseUrl}/v1/systemone`;
  const model = options.model;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    name: 'jev',
    async judge(
      state: unknown,
      questions: Record<string, JudgeQuestion>,
    ): Promise<Record<string, JudgeAnswer>> {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify({ model, state, questions }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`Jev HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
      }

      const body = (await res.json()) as { answers?: unknown };
      if (typeof body.answers !== 'object' || body.answers === null || Array.isArray(body.answers)) {
        throw new Error('Jev 响应缺少 answers 字段');
      }

      const out: Record<string, JudgeAnswer> = {};
      for (const [key, value] of Object.entries(body.answers as Record<string, unknown>)) {
        const parsed = parseAnswer(value);
        if (parsed) out[key] = parsed;
      }
      return out;
    },
  };
}
