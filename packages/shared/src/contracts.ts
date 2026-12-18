import type { EventQuery, KeroEvent, NewEvent } from './events.ts';

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface ChatOptions {
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly json?: boolean;
}

export interface ModelProvider {
  readonly name: string;
  chat(messages: readonly ChatMessage[], options?: ChatOptions): Promise<string>;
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
