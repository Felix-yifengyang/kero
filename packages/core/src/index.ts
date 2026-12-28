// Kero 框里核心入口：只允许依赖 @kero/shared 与 Node 内置模块。

export type { Decision } from '@kero/shared';
export { Agent, type AgentOptions, type BeforeToolCallHook } from './agent.ts';
export { ContextManager, DEFAULT_THREAD_ID, estimateTokens, type ContextManagerOptions } from './context.ts';
export { DocStore, type DocStoreOptions } from './doc-store.ts';
export { EventBus, type EventBusOptions, type EventErrorHandler, type EventHandler } from './event-bus.ts';
export { MemorySystem, loadMemoryEntries, parseMemoryMarkdown, type MemoryEntry, type MemoryKind, type MemorySystemOptions } from './memory/index.ts';
export { Pulse, type PulseContext, type PulseHandleResult, type PulseHandler, type PulseOptions } from './pulse.ts';
export { TaskScheduler, type CreateTaskInput, type TaskRecord, type TaskSchedulerOptions, type TaskScope, type TaskState } from './tasks.ts';
