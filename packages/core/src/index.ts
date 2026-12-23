// Kero 框里核心入口：只允许依赖 @kero/shared 与 Node 内置模块。

export type { Decision, TaskStatus } from '@kero/shared';
export {
  summarizeActivity,
  type ActivitySummary,
  type EventSummarizer,
  type WindowDuration,
} from './activity.ts';
export { Agent, type AgentOptions, type BeforeToolCallHook } from './agent.ts';
export {
  ContextManager,
  DEFAULT_THREAD_ID,
  estimateTokens,
  type ContextManagerOptions,
} from './context.ts';
export {
  EventBus,
  type EventBusOptions,
  type EventErrorHandler,
  type EventHandler,
} from './event-bus.ts';
export {
  MemorySystem,
  loadMemoryEntries,
  parseMemoryMarkdown,
  type GovernanceAction,
  type GovernanceResult,
  type MemoryCandidate,
  type MemoryEntry,
  type MemoryKind,
  type MemorySystemOptions,
  type PerceivedKind,
} from './memory/index.ts';
export { Pulse, type PulseOptions } from './pulse.ts';
export { createQueryTool } from './extensions/query.ts';
