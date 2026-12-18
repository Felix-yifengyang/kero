import type { EventQuery, EventStore, KeroEvent, NewEvent } from '@kero/shared';

export type EventHandler = (event: KeroEvent) => void | Promise<void>;
export type EventErrorHandler = (event: KeroEvent, error: unknown) => void;

export interface EventBusOptions {
  readonly onError?: EventErrorHandler;
}

/** 框里事件总线：先落盘，再按模式分发给订阅者，单个订阅者出错不影响其余。 */
export class EventBus {
  private readonly handlers = new Map<string, Set<EventHandler>>();
  private readonly store: EventStore;
  private readonly onError: EventErrorHandler;

  constructor(store: EventStore, options: EventBusOptions = {}) {
    this.store = store;
    this.onError =
      options.onError ??
      ((event, err) => {
        console.error(`[kero] 事件处理出错 (${event.type}):`, err);
      });
  }

  async emit<TType extends string, TData>(
    event: NewEvent<TType, TData>,
  ): Promise<KeroEvent<TType, TData>> {
    const saved = await this.store.append(event);
    this.dispatch(saved);
    return saved;
  }

  query(filter?: EventQuery): Promise<readonly KeroEvent[]> {
    return this.store.query(filter);
  }

  /** 订阅事件。支持精确类型、`prefix.*` 和 `*`，返回取消订阅函数。 */
  on(pattern: string, handler: EventHandler): () => void {
    let set = this.handlers.get(pattern);
    if (!set) {
      set = new Set();
      this.handlers.set(pattern, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.handlers.delete(pattern);
    };
  }

  private dispatch(event: KeroEvent): void {
    for (const [pattern, set] of this.handlers) {
      if (!matches(pattern, event.type)) continue;
      for (const handler of [...set]) {
        try {
          const result = handler(event);
          if (result instanceof Promise) {
            result.catch((err: unknown) => {
              this.onError(event, err);
            });
          }
        } catch (err: unknown) {
          this.onError(event, err);
        }
      }
    }
  }
}

function matches(pattern: string, type: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}
