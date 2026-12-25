import type { KeroEvent } from '@kero/shared';

export type EventSummarizer = (events: readonly KeroEvent[], now: number) => unknown;

export interface WindowDuration {
  readonly app: string;
  readonly title: string;
  readonly seconds: number;
}

export interface ActivitySummary {
  readonly count: number;
  readonly switches: number;
  readonly byApp: Record<string, number>;
  readonly topWindows: readonly WindowDuration[];
  readonly otherEvents: readonly {
    readonly time: string;
    readonly type: string;
    readonly data: unknown;
  }[];
}

const MAX_TOP_WINDOWS = 5;
const MAX_OTHER_EVENTS = 20;
const MAX_EVENT_DATA_CHARS = 200;

function compactData(data: unknown): unknown {
  if (data === undefined || data === null) return data;
  try {
    const raw = JSON.stringify(data);
    if (typeof raw !== 'string') return data;
    return raw.length > MAX_EVENT_DATA_CHARS ? `${raw.slice(0, MAX_EVENT_DATA_CHARS)}...` : data;
  } catch {
    return '[unserializable]';
  }
}

function readWindow(event: KeroEvent): { app: string; title: string } | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const record = event.data as Record<string, unknown>;
  const app = record['app'];
  const title = record['title'];
  if (typeof app !== 'string') return undefined;
  return { app, title: typeof title === 'string' ? title : '' };
}

/** 默认活动统计算法：切屏次数、各程序停留秒数、停留最久的前 5 个窗口，以及非窗口事件。 */
export function summarizeActivity(events: readonly KeroEvent[], now: number): ActivitySummary {
  const appSeconds = new Map<string, number>();
  const windowSeconds = new Map<string, { app: string; title: string; seconds: number }>();
  const otherEvents: { time: string; type: string; data: unknown }[] = [];

  let switches = 0;
  let current: { app: string; title: string; since: number } | undefined;

  const credit = (until: number): void => {
    if (!current) return;
    const seconds = Math.max(0, Math.round((until - current.since) / 1000));
    if (seconds === 0) return;

    appSeconds.set(current.app, (appSeconds.get(current.app) ?? 0) + seconds);
    const key = `${current.app}\0${current.title}`;
    const existing = windowSeconds.get(key);
    if (existing) {
      existing.seconds += seconds;
    } else {
      windowSeconds.set(key, { app: current.app, title: current.title, seconds });
    }
  };

  for (const event of events) {
    if (event.type === 'window.focused') {
      const win = readWindow(event);
      if (!win) continue;
      credit(event.ts);
      switches++;
      current = { app: win.app, title: win.title, since: event.ts };
      continue;
    }

    if (event.type === 'user.idle') {
      credit(event.ts);
      current = undefined;
    }

    otherEvents.push({
      time: new Date(event.ts).toLocaleString('zh-CN', { hour12: false }),
      type: event.type,
      data: compactData(event.data),
    });
  }

  credit(now);

  const byApp: Record<string, number> = {};
  for (const [app, seconds] of [...appSeconds.entries()].sort((a, b) => b[1] - a[1])) {
    byApp[app] = seconds;
  }

  const topWindows = [...windowSeconds.values()]
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, MAX_TOP_WINDOWS);

  return {
    count: events.length,
    switches,
    byApp,
    topWindows,
    otherEvents: otherEvents.slice(-MAX_OTHER_EVENTS),
  };
}
