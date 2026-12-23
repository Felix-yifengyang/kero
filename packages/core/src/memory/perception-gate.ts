import type { JudgeProvider } from '@kero/shared';

export type PerceivedKind = 'preference' | 'fact' | 'goal' | 'tentative';

export interface MemoryCandidate {
  readonly text: string;
  readonly kind: PerceivedKind;
  readonly noul: number;
  readonly confidence: number;
  readonly causeEventId: string;
}

const MIN_TEXT_LENGTH = 4;
const REMEMBER_THRESHOLD = 0.6;
const CONFIRMED_NOUL_THRESHOLD = 0.75;
const CONFIRMED_CONFIDENCE_THRESHOLD = 0.6;

const TRIVIAL_RE =
  /^(你好|嗨|hi|hello|hey|嗯+|哦+|啊+|好的?|行|可以|收到|明白|谢谢|多谢|ok|yes|no|在吗|晚安|早安|再见|拜拜)[！!。.~～？?]*$/i;

const SECRET_RE =
  /\b(sk-[a-zA-Z0-9_-]{8,}|api[_-]?key\s*[:=]|password\s*[:=]|passwd\s*[:=]|secret\s*[:=]|token\s*[:=]|bearer\s+[a-zA-Z0-9._-]{16,})/i;

export function passesPreFilter(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_TEXT_LENGTH) return false;
  if (TRIVIAL_RE.test(trimmed)) return false;
  if (SECRET_RE.test(trimmed)) return false;
  return true;
}

/** 过滤门（Perception Gate）：纯代码预筛 + 判断模型筛选分类与置信度。 */
export async function runPerceptionGate(
  judge: JudgeProvider,
  text: string,
  causeEventId: string,
): Promise<MemoryCandidate | null> {
  const trimmed = text.trim();
  if (!passesPreFilter(trimmed)) return null;

  const answers = await judge.judge(
    { user_message: trimmed },
    {
      remember: {
        type: 'noul',
        instructions:
          '这条用户消息是否包含跨对话值得长期记住的偏好、规则、确定事实、持续目标或待确认计划？一次性查询、闲聊、临时指令、纯情绪算否。',
      },
      kind: {
        type: 'choice',
        instructions: '这条消息最符合哪一类记忆？',
        criteria: {
          preference: '用户偏好、交互习惯或明确规则（例如回答风格、工具约束）。',
          fact: '已确认且较稳定的个人/环境/项目事实。',
          goal: '跨对话需要持续推进的目标或计划。',
          tentative: '用户随口提到、还没拍板或不确定的想法。',
          ignore: '不值得记住的一次性内容、闲聊或纯提问。',
        },
      },
    },
  );

  const rememberAns = answers['remember'];
  const kindAns = answers['kind'];
  if (rememberAns?.type !== 'noul' || kindAns?.type !== 'choice') {
    return null;
  }

  if (rememberAns.noul < REMEMBER_THRESHOLD || kindAns.choice === 'ignore') {
    return null;
  }

  const rawKind = kindAns.choice;
  let kind: PerceivedKind;
  if (
    rawKind === 'preference' ||
    rawKind === 'fact' ||
    rawKind === 'goal' ||
    rawKind === 'tentative'
  ) {
    kind = rawKind;
  } else {
    return null;
  }

  // 置信度不足时降级为待确认，避免把猜测污染成事实。
  if (
    kindAns.confidence < CONFIRMED_CONFIDENCE_THRESHOLD ||
    rememberAns.noul < CONFIRMED_NOUL_THRESHOLD
  ) {
    kind = 'tentative';
  }

  return {
    text: trimmed,
    kind,
    noul: rememberAns.noul,
    confidence: kindAns.confidence,
    causeEventId,
  };
}
