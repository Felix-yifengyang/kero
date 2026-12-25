import type { JudgeProvider } from '@kero/shared';

export type PerceivedKind = 'preference' | 'fact' | 'goal' | 'tentative';

export interface MemoryCandidate {
  readonly text: string;
  readonly kind: PerceivedKind;
  readonly noul: number;
  readonly confidence: number;
  readonly causeEventId: string;
}

export interface PerceptionOptions {
  readonly mode?: 'message' | 'observation';
  readonly instructions?: string;
}

const TRIVIAL_RE = /^(你好|嗨|hi|hello|hey|嗯+|哦+|啊+|好的?|行|可以|收到|明白|谢谢|多谢|ok|yes|no|在吗|晚安|早安|再见|拜拜)[！!。.~～？?]*$/i;
const SECRET_RE = /\b(sk-[a-zA-Z0-9_-]{8,}|api[_-]?key\s*[:=]|password\s*[:=]|passwd\s*[:=]|secret\s*[:=]|token\s*[:=]|bearer\s+[a-zA-Z0-9._-]{16,})/i;
const VALID_KINDS = new Set<string>(['preference', 'fact', 'goal', 'tentative']);
const MESSAGE_INSTRUCTIONS =
  '这条用户消息是否包含跨对话值得长期记住的偏好、规则、确定事实、持续目标或待确认计划？一次性查询、闲聊、临时指令、纯情绪算否。';
const OBSERVATION_INSTRUCTIONS =
  '这段用户行为观察摘要是否包含值得长期记住的稳定习惯、偏好或持续状态？偶发切屏、一次性动作、噪音一律算否。';

export function passesPreFilter(text: string): boolean {
  const s = text.trim();
  return s.length >= 4 && !TRIVIAL_RE.test(s) && !SECRET_RE.test(s);
}

/** 过滤门（Perception Gate）：纯代码预筛 + 判断模型筛选分类与置信度。 */
export async function runPerceptionGate(
  judge: JudgeProvider,
  text: string,
  causeEventId: string,
  options: PerceptionOptions = {},
): Promise<MemoryCandidate | null> {
  const trimmed = text.trim();
  const mode = options.mode ?? 'message';
  if (mode === 'observation') {
    if (trimmed.length < 4 || SECRET_RE.test(trimmed)) return null;
  } else if (!passesPreFilter(trimmed)) {
    return null;
  }

  const state = mode === 'observation' ? { observation: trimmed } : { user_message: trimmed };
  const instructions =
    options.instructions ?? (mode === 'observation' ? OBSERVATION_INSTRUCTIONS : MESSAGE_INSTRUCTIONS);

  const ans = await judge.judge(state, {
    remember: {
      type: 'noul',
      instructions,
    },
    kind: {
      type: 'choice',
      instructions: mode === 'observation' ? '这段观察最符合哪一类记忆？' : '这条消息最符合哪一类记忆？',
      criteria: {
        preference: '用户偏好、交互习惯或明确规则',
        fact: '已确认且较稳定的个人/环境/项目事实',
        goal: '跨对话需要持续推进的目标或计划',
        tentative: '尚未稳定的习惯、随口提到或不确定的想法',
        ignore: '不值得记住的一次性内容、噪音、闲聊或纯提问',
      },
    },
  });

  const rem = ans['remember'];
  const k = ans['kind'];
  if (rem?.type !== 'noul' || k?.type !== 'choice' || rem.noul < 0.6 || !VALID_KINDS.has(k.choice)) return null;

  const kind: PerceivedKind = k.confidence < 0.6 || rem.noul < 0.75 ? 'tentative' : (k.choice as PerceivedKind);
  return { text: trimmed, kind, noul: rem.noul, confidence: k.confidence, causeEventId };
}
