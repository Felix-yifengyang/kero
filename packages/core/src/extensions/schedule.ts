import type { Tool } from '@kero/shared';
import type { TaskScheduler, TaskScope } from '../tasks.ts';

function parseRunAt(args: Record<string, unknown>): number {
  const delaySec = args['delaySeconds'];
  if (typeof delaySec === 'number' && Number.isFinite(delaySec) && delaySec >= 0) {
    return Date.now() + Math.round(delaySec * 1000);
  }
  const raw = args['runAt'];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  throw new Error('请提供 delaySeconds（非负秒数）或有效的 runAt（ISO 时间/毫秒时间戳）');
}

/** 扩展工具 `schedule`：管理一次性提醒与周期定时任务。 */
export function createScheduleTool(scheduler: TaskScheduler): Tool {
  return {
    name: 'schedule',
    kind: 'extension',
    description:
      '创建、查看或取消定时任务/提醒。scope=main 在主对话执行（带上下文，适合提醒），scope=isolated 在独立会话执行（不污染主对话，适合周期汇总）。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'list', 'cancel'] },
        title: { type: 'string', description: 'create 必填：简短标题' },
        prompt: { type: 'string', description: 'create 必填：到期时发给 Kero 执行的指令' },
        delaySeconds: { type: 'number', description: 'create 可选：多少秒后执行（与 runAt 二选一）' },
        runAt: { type: ['string', 'number'], description: 'create 可选：ISO 时间字符串或毫秒时间戳' },
        intervalSeconds: { type: 'number', description: 'create 可选：周期执行间隔（秒，最小 10）' },
        scope: { type: 'string', enum: ['main', 'isolated'], description: '默认 main' },
        taskId: { type: 'string', description: 'cancel 必填：任务 ID' },
      },
      required: ['action'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const action = args['action'];
      if (action === 'list') {
        const list = scheduler.list().map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
          scope: t.scope,
          runAt: new Date(t.runAt).toLocaleString('zh-CN', { hour12: false }),
          ...(t.intervalMs ? { intervalSeconds: t.intervalMs / 1000 } : {}),
        }));
        return JSON.stringify({ count: list.length, tasks: list });
      }
      if (action === 'cancel') {
        const id = args['taskId'];
        if (typeof id !== 'string' || !id.trim()) throw new Error('缺少 taskId');
        const ok = await scheduler.cancel(id.trim());
        return ok ? `已取消任务 ${id}` : `未找到待执行任务 ${id}`;
      }
      if (action === 'create') {
        const title = args['title'];
        const prompt = args['prompt'];
        if (typeof title !== 'string' || !title.trim()) throw new Error('缺少 title');
        if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('缺少 prompt');
        const runAt = parseRunAt(args);
        const intervalSec = args['intervalSeconds'];
        const intervalMs =
          typeof intervalSec === 'number' && Number.isFinite(intervalSec) ? intervalSec * 1000 : undefined;
        const scope: TaskScope = args['scope'] === 'isolated' ? 'isolated' : 'main';
        const task = await scheduler.create({
          title,
          prompt,
          runAt,
          ...(intervalMs !== undefined ? { intervalMs } : {}),
          scope,
        });
        return JSON.stringify({
          id: task.id,
          title: task.title,
          scope: task.scope,
          runAt: new Date(task.runAt).toLocaleString('zh-CN', { hour12: false }),
          ...(task.intervalMs ? { intervalSeconds: task.intervalMs / 1000 } : {}),
        });
      }
      throw new Error(`未知 action：${String(action)}`);
    },
  };
}
