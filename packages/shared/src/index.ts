// 公共契约与类型入口：零外部依赖，所有事件、状态与框内外接口均在此定义。

export type Decision = 'allow' | 'ask' | 'deny';

export type TaskStatus = 'pending' | 'running' | 'waiting_confirm' | 'done' | 'failed';

export type { EventQuery, KeroEvent, NewEvent } from './events.ts';
export type {
  Channel,
  ChatMessage,
  ChatOptions,
  ChatResult,
  EmitEvent,
  EventStore,
  JudgeAnswer,
  JudgeChoiceAnswer,
  JudgeChoiceQuestion,
  JudgeNoulAnswer,
  JudgeNoulQuestion,
  JudgeProvider,
  JudgeQuestion,
  JudgeScoreAnswer,
  JudgeScoreQuestion,
  ModelProvider,
  Source,
} from './contracts.ts';
export type { Tool, ToolCall, ToolDefinition, ToolKind } from './tools.ts';
