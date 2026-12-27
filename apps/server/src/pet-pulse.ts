import { Pulse, type EventBus, type MemorySystem } from '@kero/core';
import type { Channel, ChatMessage, JudgeProvider, KeroEvent, ModelProvider } from '@kero/shared';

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

export interface PetPulseOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly judge?: JudgeProvider;
  readonly memory?: MemorySystem;
  readonly intervalMs?: number;
  readonly cooldownMs?: number;
  readonly systemPrompt?: string;
}

const MAX_TOP_WINDOWS = 5;
const MAX_OTHER_EVENTS = 20;
const MAX_EVENT_DATA_CHARS = 200;
const SPEAK_THRESHOLD = 0.65;
const PET_PULSE_SOURCE = 'kero-pulse';
const PET_IGNORED_PREFIXES = ['pulse.', 'agent.', 'tool.', 'memory.', 'task.', 'approval.', 'info.'];
const DEFAULT_PROMPT = [
  '你是 Kero。现在是你主动检查用户最近活动的时间。',
  '只有确有值得简短提一句的内容时，直接输出那一句话（中文，口语，简短）。',
  '否则只输出 SKIP，不要解释。',
].join('\n');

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

/** 桌宠业务活动统计：切屏次数、各程序停留秒数、停留最久的前 5 个窗口，以及非窗口事件。 */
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

function formatObservation(summary: ActivitySummary, timeText: string): string | null {
  const apps = Object.entries(summary.byApp)
    .slice(0, 5)
    .map(([app, sec]) => `${app}(${Math.max(1, Math.round(sec / 60))}分钟)`);
  if (apps.length === 0 && summary.otherEvents.length === 0) return null;
  const parts = [`[${timeText}] 桌面活动观察：切屏 ${summary.switches} 次`];
  if (apps.length > 0) parts.push(`主要应用：${apps.join('、')}`);
  if (summary.topWindows.length > 0) {
    const titles = summary.topWindows
      .slice(0, 3)
      .map((w) => (w.title ? `${w.app}:${w.title}` : w.app));
    parts.push(`停留窗口：${titles.join('；')}`);
  }
  return parts.join('；');
}

/** 桌宠业务层 Pulse：默默向底座沉淀活动观察，并在拐点时经哨兵门决定是否主动搭话。 */
export function createPetPulse(options: PetPulseOptions): Pulse {
  const systemPrompt = options.systemPrompt ?? DEFAULT_PROMPT;

  return new Pulse({
    bus: options.bus,
    source: PET_PULSE_SOURCE,
    filter: (event) =>
      event.type !== 'user.said' && !PET_IGNORED_PREFIXES.some((prefix) => event.type.startsWith(prefix)),
    ...(options.intervalMs !== undefined ? { intervalMs: options.intervalMs } : {}),
    ...(options.cooldownMs !== undefined ? { cooldownMs: options.cooldownMs } : {}),
    onBatch: async ({ events, now, latestEventId }) => {
      const summary = summarizeActivity(events, now);
      const timeText = new Date(now).toLocaleString('zh-CN', { hour12: false });

      if (options.memory) {
        const observation = formatObservation(summary, timeText);
        if (observation) {
          void options.memory.processObservation(observation, latestEventId).catch((err: unknown) => {
            console.error('[pet-pulse] memory error:', err instanceof Error ? err.message : String(err));
          });
        }
      }

      if (options.judge) {
        let speakAns;
        try {
          const answers = await options.judge.judge(
            { time: timeText, summary },
            {
              speak: {
                type: 'noul',
                instructions:
                  '根据用户这段桌面活动统计，此刻是否确有必要简短提醒或搭一句？（常规切屏、正常工作、无异常变化一律算否）',
              },
            },
          );
          speakAns = answers['speak'];
        } catch (err: unknown) {
          console.error('[pet-pulse] judge error:', err instanceof Error ? err.message : String(err));
          return { acted: false, meta: { judgeError: true } };
        }
        if (speakAns?.type !== 'noul' || speakAns.noul < SPEAK_THRESHOLD) {
          return {
            acted: false,
            meta: {
              gated: true,
              ...(speakAns?.type === 'noul' ? { noul: speakAns.noul } : {}),
            },
          };
        }
      }

      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: `当前时间：${timeText}\n本段活动统计：\n${JSON.stringify(summary)}`,
        },
      ];

      const reply = (await options.model.chat(messages)).content.trim();
      if (!reply || /^SKIP\b/i.test(reply)) return { acted: false };

      await options.bus.emit({
        type: 'agent.replied',
        source: PET_PULSE_SOURCE,
        ts: now,
        cause: latestEventId,
        data: { text: reply },
      });
      await options.channel.send(reply);
      return { acted: true };
    },
  });
}
