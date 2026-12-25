import type { JudgeProvider } from '@kero/shared';
import type { EventBus } from '../event-bus.ts';
import { runGovernanceGate } from './governance-gate.ts';
import { runPerceptionGate } from './perception-gate.ts';
import { runRetrievalGateSplit, type RetrievedMemory } from './retrieval-gate.ts';

export interface MemorySystemOptions {
  readonly bus: EventBus;
  readonly judge: JudgeProvider;
  readonly filePath: string;
}

/** 三道门记忆系统：回复前走检索门，回复后串行异步走过滤门 → 治理门。 */
export class MemorySystem {
  private readonly bus: EventBus;
  private readonly judge: JudgeProvider;
  private readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: MemorySystemOptions) {
    this.bus = options.bus;
    this.judge = options.judge;
    this.filePath = options.filePath;
  }

  retrieveSplit(userText: string): Promise<RetrievedMemory> {
    return runRetrievalGateSplit(this.judge, this.filePath, userText);
  }

  processMessage(userText: string, causeEventId: string): Promise<void> {
    const task = this.writeChain.then(async () => {
      const candidate = await runPerceptionGate(this.judge, userText, causeEventId);
      if (candidate) await runGovernanceGate(this.judge, this.bus, this.filePath, candidate);
    });
    this.writeChain = task.catch(() => {});
    return task;
  }

  processObservation(summaryText: string, causeEventId: string, instructions?: string): Promise<void> {
    const task = this.writeChain.then(async () => {
      const candidate = await runPerceptionGate(this.judge, summaryText, causeEventId, {
        mode: 'observation',
        ...(instructions !== undefined ? { instructions } : {}),
      });
      if (candidate) await runGovernanceGate(this.judge, this.bus, this.filePath, candidate);
    });
    this.writeChain = task.catch(() => {});
    return task;
  }
}

export { loadMemoryEntries, parseMemoryMarkdown, type MemoryEntry, type MemoryKind } from './memory-file.ts';
export { type RetrievedMemory } from './retrieval-gate.ts';
