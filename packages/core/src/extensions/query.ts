import type { EventQuery, Tool } from '@kero/shared';
import type { EventBus } from '../event-bus.ts';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new Error(`参数 ${key} 必须是字符串`);
  }
  return value.trim() || undefined;
}

function readOptionalTimestamp(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`参数 ${key} 不是有效数字`);
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      throw new Error(`参数 ${key} 无法解析为时间：${value}`);
    }
    return parsed;
  }
  throw new Error(`参数 ${key} 必须是毫秒时间戳或时间字符串`);
}

function readLimit(args: Record<string, unknown>): number {
  const value = args['limit'];
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('参数 limit 必须是数字');
  }
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(value)));
}

function readOrder(args: Record<string, unknown>): 'asc' | 'desc' {
  const value = readOptionalString(args, 'order');
  if (value === undefined) return 'desc';
  if (value !== 'asc' && value !== 'desc') {
    throw new Error('参数 order 只能是 asc 或 desc');
  }
  return value;
}

/** 扩展工具 `query`：查询 Kero 内部事件记录（只读，不越权写库）。 */
export function createQueryTool(bus: EventBus): Tool {
  return {
    name: 'query',
    kind: 'extension',
    description:
      '查询 Kero 内部事件记录（如 window.focused、user.idle、user.active、user.said、agent.replied、tool.called）。默认按时间倒序返回最近 20 条，最多 100 条。',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: '事件类型，支持精确匹配（如 user.said）或前缀通配（如 window.*）',
        },
        source: {
          type: 'string',
          description: '事件来源标识（如 windows-observer、user）',
        },
        since: {
          type: ['string', 'number'],
          description: '起始时间（包含），ISO 字符串（如 2026-12-21T00:00:00+08:00）或毫秒时间戳',
        },
        until: {
          type: ['string', 'number'],
          description: '结束时间（不包含），ISO 字符串或毫秒时间戳',
        },
        limit: {
          type: 'number',
          description: '返回条数，默认 20，最大 100',
        },
        order: {
          type: 'string',
          enum: ['asc', 'desc'],
          description: '排序方向，默认 desc（最新的在前）',
        },
      },
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const type = readOptionalString(args, 'type');
      const source = readOptionalString(args, 'source');
      const since = readOptionalTimestamp(args, 'since');
      const until = readOptionalTimestamp(args, 'until');
      const limit = readLimit(args);
      const order = readOrder(args);

      const filter: EventQuery = {
        ...(type !== undefined ? { type } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        limit,
        order,
      };

      const events = await bus.query(filter);
      const formatted = events.map((event) => ({
        id: event.id,
        time: new Date(event.ts).toLocaleString('zh-CN', { hour12: false }),
        ts: event.ts,
        type: event.type,
        source: event.source,
        data: event.data,
        ...(event.cause !== undefined ? { cause: event.cause } : {}),
      }));

      return JSON.stringify({ count: formatted.length, events: formatted });
    },
  };
}
