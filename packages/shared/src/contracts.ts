import type { EventQuery, KeroEvent, NewEvent } from './events.ts';
import type { ToolCall, ToolDefinition } from './tools.ts';

export type ChatMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string;
      readonly toolCalls?: readonly ToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
    };

export interface ChatOptions {
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly json?: boolean;
  readonly tools?: readonly ToolDefinition[];
}

export interface ChatResult {
  readonly content: string;
  readonly toolCalls?: readonly ToolCall[];
}

export interface ModelProvider {
  readonly name: string;
  chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
}

export interface JudgeNoulQuestion {
  readonly type: 'noul';
  readonly instructions: string;
  readonly criteria?: { readonly true: string; readonly false: string };
}

export interface JudgeChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly criteria: Record<string, string | null>;
}

export interface JudgeScoreQuestion {
  readonly type: 'score';
  readonly instructions: string;
  readonly criteria: readonly string[];
}

export type JudgeQuestion = JudgeNoulQuestion | JudgeChoiceQuestion | JudgeScoreQuestion;

export interface JudgeNoulAnswer {
  readonly type: 'noul';
  readonly noul: number;
}

export interface JudgeChoiceAnswer {
  readonly type: 'choice';
  readonly choice: string;
  readonly probabilities: Record<string, number>;
  readonly confidence: number;
}

export interface JudgeScoreAnswer {
  readonly type: 'score';
  readonly score: number;
  readonly probabilities: readonly number[];
  readonly confidence: number;
}

export type JudgeAnswer = JudgeNoulAnswer | JudgeChoiceAnswer | JudgeScoreAnswer;

export interface JudgeProvider {
  readonly name: string;
  judge(
    state: unknown,
    questions: Record<string, JudgeQuestion>,
  ): Promise<Record<string, JudgeAnswer>>;
}

export interface EventStore {
  append<TType extends string, TData>(
    event: NewEvent<TType, TData>,
  ): Promise<KeroEvent<TType, TData>>;
  query(filter?: EventQuery): Promise<readonly KeroEvent[]>;
}

export type EmitEvent = <TType extends string, TData>(
  event: NewEvent<TType, TData>,
) => Promise<void>;

export interface Source {
  readonly name: string;
  start(emit: EmitEvent): void | Promise<void>;
  stop?(): void | Promise<void>;
}

export interface Channel {
  readonly name: string;
  send(content: string): Promise<void>;
}
