import { Pulse, type ContextManager, type EventBus, type MemorySystem } from '@kero/core';
import type { Channel, ChatMessage, KeroEvent, ModelProvider } from '@kero/shared';
import type { ServerModule } from '../module.ts';

export interface ActivityNode {
  readonly app: string;
  readonly seconds: number;
  readonly title: string;
}

export interface ActivityEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
}

export interface ActivityGraph {
  readonly start: string;
  readonly end: string;
  readonly nodes: readonly ActivityNode[];
  readonly edges: readonly ActivityEdge[];
}

export interface PetPulseOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly channel: Channel;
  readonly context?: ContextManager;
  readonly memory?: MemorySystem;
  readonly eventTypes?: readonly string[];
  readonly intervalMs?: number;
  readonly cooldownMs?: number;
  readonly systemPrompt?: string;
}

export interface PetControllerOptions extends PetPulseOptions {
  readonly emitSse?: (event: string, data: unknown) => void;
  readonly autoStart?: boolean;
}

const MAX_NODES = 6;
const MAX_EDGES = 8;
const IDLE_NODE = '离开';
const PET_PULSE_SOURCE = 'kero-pulse';
const PET_PATHS = new Set(['/pulse', '/pulse/trigger']);
const DEFAULT_PET_EVENTS = ['window.focused', 'user.idle', 'user.active'] as const;
const DEFAULT_PROMPT = [
  '你是陪在用户桌面的 Kero。',
  '结合下面的活动流转、你们聊过的话题和记忆，有感而发给用户写一封自然的信；没什么想说的就输出 SKIP。',
].join('\n');

const fmtClock = (ts: number) =>
  new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

const fmtDuration = (seconds: number) => {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.round(seconds / 60);
  return mins >= 60 ? `${Math.floor(mins / 60)}h${mins % 60 ? `${mins % 60}m` : ''}` : `${mins}m`;
};

function readRecord(data: unknown): Record<string, unknown> | undefined {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : undefined;
}

function readDurationSec(rec: Record<string, unknown> | undefined): number | undefined {
  const raw = rec?.['durationSec'];
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : undefined;
}

/** 把桌面事件聚合成有向流转图：起止节点、各应用停留时长与代表标题、节点间跳转次数。 */
export function buildActivityGraph(events: readonly KeroEvent[], now: number): ActivityGraph | null {
  const appSeconds = new Map<string, number>();
  const appTitles = new Map<string, Map<string, number>>();
  const edgeCounts = new Map<string, { from: string; to: string; count: number }>();

  let start: string | undefined;
  let prevNode: string | undefined;
  let current: { app: string; title: string; since: number } | undefined;

  const credit = (app: string, title: string, seconds: number) => {
    if (seconds <= 0) return;
    appSeconds.set(app, (appSeconds.get(app) ?? 0) + seconds);
    if (title) {
      let titles = appTitles.get(app);
      if (!titles) {
        titles = new Map();
        appTitles.set(app, titles);
      }
      titles.set(title, (titles.get(title) ?? 0) + seconds);
    }
  };

  const addEdge = (from: string | undefined, to: string) => {
    if (!from || from === to) return;
    const key = `${from}\0${to}`;
    const existing = edgeCounts.get(key);
    if (existing) existing.count++;
    else edgeCounts.set(key, { from, to, count: 1 });
  };

  for (const event of events) {
    const rec = readRecord(event.data);
    if (event.type === 'window.focused') {
      const app = typeof rec?.['app'] === 'string' ? rec['app'] : undefined;
      if (!app) continue;
      const title = typeof rec?.['title'] === 'string' ? rec['title'] : '';
      if (current) {
        const dur = readDurationSec(rec) ?? Math.max(0, Math.round((event.ts - current.since) / 1000));
        credit(current.app, current.title, dur);
      }
      start ??= app;
      addEdge(prevNode, app);
      prevNode = app;
      current = { app, title, since: event.ts };
      continue;
    }

    if (event.type === 'user.idle') {
      if (current) {
        const dur = readDurationSec(rec) ?? Math.max(0, Math.round((event.ts - current.since) / 1000));
        credit(current.app, current.title, dur);
        current = undefined;
      }
      start ??= IDLE_NODE;
      addEdge(prevNode, IDLE_NODE);
      prevNode = IDLE_NODE;
      continue;
    }

    if (event.type === 'user.active') {
      const idleSec = typeof rec?.['idleSec'] === 'number' && Number.isFinite(rec['idleSec']) ? Math.round(rec['idleSec']) : 0;
      if (idleSec > 0) credit(IDLE_NODE, '', idleSec);
      start ??= IDLE_NODE;
      prevNode = IDLE_NODE;
    }
  }

  if (current) {
    credit(current.app, current.title, Math.max(0, Math.round((now - current.since) / 1000)));
  }

  if (!start || !prevNode) return null;

  const nodes: ActivityNode[] = [...appSeconds.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_NODES)
    .map(([app, seconds]) => {
      const titles = appTitles.get(app);
      const topTitle = titles ? [...titles.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '' : '';
      return { app, seconds, title: topTitle };
    });

  const edges: ActivityEdge[] = [...edgeCounts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_EDGES);

  return { start, end: prevNode, nodes, edges };
}

/** 序列化为极简纯文本边表，同时供 LLM 与记忆观察沉淀复用。 */
export function formatActivityGraph(graph: ActivityGraph, fromTs: number, toTs: number): string {
  const lines = [`[${fmtClock(fromTs)}–${fmtClock(toTs)}] 起于 ${graph.start} → 止于 ${graph.end}`];
  if (graph.nodes.length > 0) {
    lines.push('节点:');
    for (const n of graph.nodes) {
      lines.push(`- ${n.app} ${fmtDuration(n.seconds)}${n.title ? ` (${n.title})` : ''}`);
    }
  }
  if (graph.edges.length > 0) {
    lines.push('流转:');
    for (const e of graph.edges) {
      lines.push(`- ${e.from} -> ${e.to}: ${e.count}`);
    }
  }
  return lines.join('\n');
}

/** 桌宠业务层 Pulse：沉淀活动流转观察，并复用 ContextManager 自然写信。 */
export function createPetPulse(options: PetPulseOptions): Pulse {
  const prompt = options.systemPrompt ?? DEFAULT_PROMPT;
  const allowedEvents = new Set<string>(options.eventTypes ?? DEFAULT_PET_EVENTS);

  return new Pulse({
    bus: options.bus,
    channel: options.channel,
    source: PET_PULSE_SOURCE,
    filter: (event) => allowedEvents.has(event.type),
    ...(options.intervalMs !== undefined ? { intervalMs: options.intervalMs } : {}),
    ...(options.cooldownMs !== undefined ? { cooldownMs: options.cooldownMs } : {}),
    onBatch: async ({ events, now, latestEventId }) => {
      const graph = buildActivityGraph(events, now);
      if (!graph) return { acted: false };

      const flowText = formatActivityGraph(graph, events[0]!.ts, now);
      if (options.memory) {
        void options.memory.processObservation(flowText, latestEventId).catch((err: unknown) => {
          console.error('[pet-pulse] memory error:', err instanceof Error ? err.message : String(err));
        });
      }

      const userPrompt = `${prompt}\n\n${flowText}`;
      const messages: ChatMessage[] = options.context
        ? await options.context.buildMessages(userPrompt, latestEventId, undefined, now)
        : [
            { role: 'system', content: prompt },
            { role: 'user', content: flowText },
          ];

      const reply = (await options.model.chat(messages)).content.trim();
      if (!reply || /^SKIP\b/i.test(reply)) return { acted: false };

      return { acted: true, reply };
    },
  });
}

/** 桌宠业务模块（与 info 平级，统一通过 ServerModule 接入服务端）。 */
export function createPetController(options: PetControllerOptions): ServerModule {
  const pulse = createPetPulse(options);
  if (options.autoStart !== false) pulse.start();

  return {
    name: 'pet',
    matches: (pathname) => PET_PATHS.has(pathname),
    stop: () => pulse.stop(),
    async handleRequest(req, res, url, method, { readObject, sendJson }) {
      if (!PET_PATHS.has(url.pathname)) return false;
      if (url.pathname === '/pulse') {
        if (method === 'GET') return sendJson(res, 200, { enabled: pulse.isEnabled }), true;
        if (method === 'POST') {
          const enabled = (await readObject(req))['enabled'];
          if (typeof enabled !== 'boolean') return sendJson(res, 400, { error: 'enabled 必须是布尔值' }), true;
          if (enabled) pulse.start();
          else pulse.stop();
          options.emitSse?.('pulse', { enabled: pulse.isEnabled });
          return sendJson(res, 200, { enabled: pulse.isEnabled }), true;
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
      }
      if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' }), true;
      return sendJson(res, 200, { ok: true, acted: await pulse.runOnce() }), true;
    },
  };
}
