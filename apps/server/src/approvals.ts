import { randomUUID } from 'node:crypto';
import type { Decision, Tool, ToolCall } from '@kero/shared';

export interface PendingApproval {
  readonly id: string;
  readonly tool: string;
  readonly kind: Tool['kind'];
  readonly args: Record<string, unknown>;
  readonly ts: number;
}

export type ApprovalEvent =
  | { readonly state: 'requested'; readonly item: PendingApproval }
  | { readonly state: 'resolved'; readonly id: string; readonly decision: 'allow' | 'deny' };

interface QueueEntry {
  readonly item: PendingApproval;
  readonly resolve: (decision: Decision) => void;
  readonly timer: NodeJS.Timeout;
}

/** 工具审批队列：挂起需要用户确认的调用，超时自动拒绝。 */
export class ApprovalQueue {
  private readonly pending = new Map<string, QueueEntry>();
  private readonly timeoutMs: number;
  private readonly onEvent: (event: ApprovalEvent) => void;

  constructor(options: { timeoutMs?: number; onEvent: (event: ApprovalEvent) => void }) {
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.onEvent = options.onEvent;
  }

  listPending(): PendingApproval[] {
    return Array.from(this.pending.values(), (entry) => entry.item);
  }

  request(call: ToolCall, tool: Tool): Promise<Decision> {
    const item: PendingApproval = {
      id: randomUUID(),
      tool: call.name,
      kind: tool.kind,
      args: call.args,
      ts: Date.now(),
    };

    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => this.settle(item.id, 'deny'), this.timeoutMs);
      this.pending.set(item.id, { item, resolve, timer });
      this.onEvent({ state: 'requested', item });
    });
  }

  resolve(id: string, allow: boolean): boolean {
    return this.settle(id, allow ? 'allow' : 'deny');
  }

  clear(): void {
    for (const id of [...this.pending.keys()]) this.settle(id, 'deny');
  }

  private settle(id: string, decision: 'allow' | 'deny'): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pending.delete(id);
    entry.resolve(decision);
    this.onEvent({ state: 'resolved', id, decision });
    return true;
  }
}
