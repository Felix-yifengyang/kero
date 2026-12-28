import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { Agent, ContextManager, DocStore, EventBus, MemorySystem, TaskScheduler } from '@kero/core';
import type { Channel, EventQuery, JudgeProvider, KeroEvent, ModelProvider, NewEvent } from '@kero/shared';
import { ApprovalQueue } from './approvals.ts';
import { createDeepSeekModel } from './deepseek.ts';
import { createQueryTool } from './extensions/query.ts';
import { createScheduleTool } from './extensions/schedule.ts';
import { createSearchTool, type SearchProvider } from './extensions/search.ts';
import { createInfoController } from './info/index.ts';
import { createJevJudge } from './jev.ts';
import type { ServerModule } from './module.ts';
import { createPetPulse } from './pet-pulse.ts';
import { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';
import { createTavilySearch } from './tavily.ts';
import { createBashTool } from './tools/bash.ts';
import { createEditTool } from './tools/edit.ts';
import { createReadTool } from './tools/read.ts';
import { createWriteTool } from './tools/write.ts';

const ROOT_DIR = resolve(import.meta.dirname, '../../..');
const MAX_BODY_BYTES = 64 * 1024;
const HEALTH_CACHE_MS = 30_000;
const HEALTH_TIMEOUT_MS = 5_000;
const KNOWN_PATHS = new Set(['/events', '/messages', '/chat', '/stream', '/pulse', '/pulse/trigger', '/approvals', '/tasks']);
const EDITABLE_FILES = new Set(['MEMORY.md', 'SOUL.md', 'RULES.md']);

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const requireEnv = (name: string) => {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`缺少环境变量 ${name}`);
  return v;
};

const reqStr = (rec: Record<string, unknown>, key: string) => {
  const v = rec[key];
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `${key} 必须是非空字符串`);
  return v.trim();
};

const optStr = (rec: Record<string, unknown>, key: string) =>
  rec[key] === undefined ? undefined : reqStr(rec, key);

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function checkAuth(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((total += buf.length) > MAX_BODY_BYTES) throw new HttpError(413, '请求体超过 64KB 限制');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) throw new HttpError(400, '请求体不能为空');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  return parsed as Record<string, unknown>;
}

function parseNewEvent(rec: Record<string, unknown>): NewEvent {
  const type = reqStr(rec, 'type');
  const source = reqStr(rec, 'source');
  if (!('data' in rec)) throw new HttpError(400, '缺少 data 字段');
  const { ts, data } = rec;
  if (ts !== undefined && (typeof ts !== 'number' || !Number.isFinite(ts))) {
    throw new HttpError(400, 'ts 必须是有限数字（毫秒时间戳）');
  }
  const causeVal = optStr(rec, 'cause');
  return { type, source, data, ...(ts !== undefined ? { ts } : {}), ...(causeVal ? { cause: causeVal } : {}) };
}

function parseEventQuery(params: URLSearchParams): EventQuery {
  const optNum = (name: string) => {
    const raw = params.get(name);
    if (raw === null || raw === '') return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new HttpError(400, `查询参数 ${name} 必须是数字`);
    return n;
  };
  const order = params.get('order')?.trim();
  if (order && order !== 'asc' && order !== 'desc') throw new HttpError(400, '查询参数 order 只能是 asc 或 desc');
  const type = params.get('type')?.trim();
  const source = params.get('source')?.trim();
  const since = optNum('since');
  const until = optNum('until');
  const limit = optNum('limit');
  return {
    ...(type ? { type } : {}),
    ...(source ? { source } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(order === 'asc' || order === 'desc' ? { order } : {}),
  };
}

function applyCors(req: IncomingMessage, res: ServerResponse, allowList: readonly string[]): void {
  const origin = req.headers.origin;
  if (!origin) return;
  let allowed = allowList.length > 0 && (allowList.includes('*') || allowList.includes(origin));
  if (allowList.length === 0) {
    try {
      const u = new URL(origin);
      allowed = (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === 'tauri.localhost');
    } catch {
      allowed = false;
    }
  }
  if (!allowed) return;
  res.setHeader('Access-Control-Allow-Origin', allowList.includes('*') ? '*' : origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

type MessageRole = 'user' | 'assistant' | 'pulse';

interface PublicMessage {
  readonly id: string;
  readonly ts: number;
  readonly role: MessageRole;
  readonly text: string;
}

function toPublicMessage(event: KeroEvent): PublicMessage | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const { text } = event.data as Record<string, unknown>;
  if (typeof text !== 'string') return undefined;
  if (event.type === 'user.said') return { id: event.id, ts: event.ts, role: 'user', text };
  if (event.type === 'agent.replied') {
    const via = (event.data as Record<string, unknown>)['via'];
    const isPulse = via === 'pulse' || event.source === 'kero-pulse';
    return { id: event.id, ts: event.ts, role: isPulse ? 'pulse' : 'assistant', text };
  }
  return undefined;
}

function eventThreadId(event: KeroEvent): string {
  const raw = typeof event.data === 'object' && event.data !== null ? (event.data as Record<string, unknown>)['threadId'] : undefined;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : 'main';
}

async function queryMessages(bus: EventBus, params: URLSearchParams): Promise<{ messages: PublicMessage[]; hasMore: boolean; nextCursor?: number }> {
  const limitRaw = params.get('limit');
  const limit = limitRaw ? Math.min(100, Math.max(1, Math.floor(Number(limitRaw)))) : 6;
  if (!Number.isFinite(limit)) throw new HttpError(400, '查询参数 limit 必须是数字');
  const untilRaw = params.get('until');
  const until = untilRaw ? Number(untilRaw) : undefined;
  if (until !== undefined && !Number.isFinite(until)) throw new HttpError(400, '查询参数 until 必须是数字');
  const threadId = params.get('threadId')?.trim() || 'main';

  const q = { ...(until !== undefined ? { until } : {}), order: 'desc' as const, limit };
  const [users, agents] = await Promise.all([
    bus.query({ ...q, type: 'user.said' }),
    bus.query({ ...q, type: 'agent.replied' }),
  ]);

  const desc = [...users, ...agents]
    .filter((e) => eventThreadId(e) === threadId)
    .flatMap((e) => {
      const m = toPublicMessage(e);
      return m ? [m] : [];
    })
    .sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));

  const picked = desc.slice(0, limit);
  const anyFull = users.length >= limit || agents.length >= limit;
  const hasMore = desc.length > limit || anyFull;
  const oldest = picked[picked.length - 1];
  return { messages: picked.reverse(), hasMore, ...(oldest ? { nextCursor: oldest.ts } : {}) };
}

interface ProbeResult {
  readonly ok: boolean;
  readonly ms?: number;
  readonly name?: string;
  readonly enabled?: boolean;
  readonly error?: string;
}

interface HealthReport {
  readonly ok: boolean;
  readonly db: ProbeResult;
  readonly llm: ProbeResult;
  readonly judge: ProbeResult;
  readonly search: ProbeResult;
}

async function runProbe(fn: () => Promise<unknown>, name?: string): Promise<ProbeResult> {
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), HEALTH_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, ...(name ? { name } : {}), ms: Date.now() - start };
  } catch (err: unknown) {
    return {
      ok: false,
      ...(name ? { name } : {}),
      ms: Date.now() - start,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function createHealthChecker(
  sql: ReturnType<typeof postgres>,
  model: ModelProvider,
  judge: JudgeProvider | undefined,
  search: SearchProvider | undefined,
): (fresh: boolean) => Promise<HealthReport> {
  let cached: { at: number; report: HealthReport } | null = null;
  let inflight: Promise<HealthReport> | null = null;

  return async (fresh: boolean): Promise<HealthReport> => {
    if (!fresh && cached && Date.now() - cached.at < HEALTH_CACHE_MS) {
      return cached.report;
    }
    if (inflight) return inflight;

    inflight = (async () => {
      const [db, llm, judgeRes, searchRes] = await Promise.all([
        runProbe(() => sql`SELECT 1`),
        runProbe(() => model.chat([{ role: 'user', content: 'ping' }], { maxTokens: 1 }), model.name),
        judge
          ? runProbe(
              () => judge.judge({ ok: true }, { alive: { type: 'noul', instructions: 'Is ok true?' } }),
              judge.name,
            )
          : Promise.resolve<ProbeResult>({ ok: false, enabled: false }),
        search
          ? runProbe(() => search.search('ping', 1), search.name)
          : Promise.resolve<ProbeResult>({ ok: false, enabled: false }),
      ]);
      const ok = db.ok && llm.ok && (judge ? judgeRes.ok : true) && (search ? searchRes.ok : true);
      const report: HealthReport = { ok, db, llm, judge: judgeRes, search: searchRes };
      cached = { at: Date.now(), report };
      return report;
    })().finally(() => {
      inflight = null;
    });

    return inflight;
  };
}

interface ServerDeps {
  readonly bus: EventBus;
  readonly agent: Agent;
  readonly approvals: ApprovalQueue;
  readonly tasks: TaskScheduler;
  readonly clients: Set<ServerResponse>;
  readonly emitSse: (event: string, data: unknown) => void;
  readonly token: string | undefined;
  readonly corsOrigins: readonly string[];
  readonly docs: DocStore;
  readonly checkHealth: (fresh: boolean) => Promise<HealthReport>;
  readonly getPulse: () => boolean;
  readonly setPulse: (enabled: boolean) => void;
  readonly triggerPulse: () => Promise<boolean>;
  readonly modules: readonly ServerModule[];
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, d: ServerDeps): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';
  applyCors(req, res, d.corsOrigins);
  if (method === 'OPTIONS') return void res.writeHead(204).end();
  if (method === 'GET' && url.pathname === '/health') {
    const report = await d.checkHealth(url.searchParams.get('fresh') === '1');
    return sendJson(res, report.ok ? 200 : 503, report);
  }
  const approvalMatch = /^\/approvals\/([^/]+)$/.exec(url.pathname);
  const taskCancelMatch = /^\/tasks\/([^/]+)\/cancel$/.exec(url.pathname);
  const fileMatch = /^\/files\/([^/]+)$/.exec(url.pathname);
  const matchedModule = d.modules.find((m) => m.matches(url.pathname));
  if (!KNOWN_PATHS.has(url.pathname) && !matchedModule && !approvalMatch && !taskCancelMatch && !fileMatch) {
    return sendJson(res, 404, { error: 'Not Found' });
  }
  if (!checkAuth(req, d.token)) return sendJson(res, 401, { error: 'Unauthorized' });

  if (matchedModule && (await matchedModule.handleRequest(req, res, url, method, { readObject, sendJson }))) return;

  if (fileMatch) {
    const name = decodeURIComponent(fileMatch[1]!);
    if (!EDITABLE_FILES.has(name) || !d.docs.has(name)) return sendJson(res, 404, { error: 'File Not Found' });
    if (method === 'GET') {
      return sendJson(res, 200, { name, content: await d.docs.read(name) });
    }
    if (method === 'PUT') {
      const content = (await readObject(req))['content'];
      if (typeof content !== 'string') throw new HttpError(400, 'content 必须是字符串');
      try {
        await d.docs.write(name, content);
      } catch (err: unknown) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
      return sendJson(res, 200, { ok: true, name });
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  if (url.pathname === '/tasks') {
    if (method === 'GET') return sendJson(res, 200, { tasks: d.tasks.list() });
    if (method === 'POST') {
      const rec = await readObject(req);
      const runAt = rec['runAt'];
      if (typeof runAt !== 'number' || !Number.isFinite(runAt)) throw new HttpError(400, 'runAt 必须是毫秒时间戳');
      const intervalMs = rec['intervalMs'];
      if (intervalMs !== undefined && (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs))) {
        throw new HttpError(400, 'intervalMs 必须是数字');
      }
      const scope = rec['scope'] === 'isolated' ? 'isolated' : 'main';
      try {
        const task = await d.tasks.create({
          title: reqStr(rec, 'title'),
          prompt: reqStr(rec, 'prompt'),
          runAt,
          ...(intervalMs !== undefined ? { intervalMs } : {}),
          scope,
        });
        return sendJson(res, 201, task);
      } catch (err: unknown) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }
  if (taskCancelMatch) {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
    const ok = await d.tasks.cancel(decodeURIComponent(taskCancelMatch[1]!));
    return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'Task Not Found' });
  }

  if (url.pathname === '/approvals') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
    return sendJson(res, 200, { pending: d.approvals.listPending() });
  }
  if (approvalMatch) {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
    const allow = (await readObject(req))['allow'];
    if (typeof allow !== 'boolean') throw new HttpError(400, 'allow 必须是布尔值');
    if (!d.approvals.resolve(decodeURIComponent(approvalMatch[1]!), allow)) {
      return sendJson(res, 404, { error: 'Approval Not Found' });
    }
    return sendJson(res, 200, { ok: true });
  }

  if (url.pathname === '/events') {
    if (method === 'POST') return sendJson(res, 201, await d.bus.emit(parseNewEvent(await readObject(req))));
    if (method === 'GET') return sendJson(res, 200, { events: await d.bus.query(parseEventQuery(url.searchParams)) });
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }
  if (url.pathname === '/messages') {
    if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
    return sendJson(res, 200, await queryMessages(d.bus, url.searchParams));
  }
  if (url.pathname === '/chat') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
    const rec = await readObject(req);
    const streamId = randomUUID();
    const reply = await d.agent.handleMessage(reqStr(rec, 'text'), optStr(rec, 'source') ?? 'user', optStr(rec, 'threadId'), {
      onDelta: (delta) => d.emitSse('delta', { streamId, delta }),
      onToolStatus: (info) => d.emitSse('tool', { streamId, ...info }),
    });
    return sendJson(res, 200, { reply });
  }
  if (url.pathname === '/pulse') {
    if (method === 'GET') return sendJson(res, 200, { enabled: d.getPulse() });
    if (method === 'POST') {
      const enabled = (await readObject(req))['enabled'];
      if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled 必须是布尔值');
      d.setPulse(enabled);
      return sendJson(res, 200, { enabled: d.getPulse() });
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }
  if (url.pathname === '/pulse/trigger') {
    if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
    return sendJson(res, 200, { ok: true, acted: await d.triggerPulse() });
  }

  if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  res.write(': ok\n\n');
  d.clients.add(res);
  req.on('close', () => d.clients.delete(res));
}

async function main(): Promise<void> {
  const envPath = resolve(ROOT_DIR, '.env');
  if (existsSync(envPath)) process.loadEnvFile(envPath);

  const env = (k: string) => process.env[k]?.trim() || undefined;
  const portRaw = env('KERO_PORT');
  const port = portRaw ? Number(portRaw) : 3210;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`KERO_PORT 无效：${portRaw}`);

  const host = env('KERO_HOST') ?? '127.0.0.1';
  const dataDir = env('KERO_DATA_DIR') ?? resolve(ROOT_DIR, 'data');
  const corsOrigins = (process.env['KERO_CORS_ORIGIN'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const sql = postgres(requireEnv('DATABASE_URL'), { connect_timeout: 8, onnotice: () => {} });

  await initEventsTable(sql);
  const bus = new EventBus(new PostgresEventStore(sql));
  const model = createDeepSeekModel({
    apiKey: requireEnv('DEEPSEEK_API_KEY'),
    model: requireEnv('DEEPSEEK_MODEL'),
    baseUrl: requireEnv('DEEPSEEK_BASE_URL'),
  });

  let agentRef: Agent | undefined;
  const tasks = new TaskScheduler({
    bus,
    onDue: async (task) => {
      if (!agentRef) return;
      await agentRef.handleMessage(
        task.prompt,
        'kero-task',
        task.scope === 'isolated' ? `task-${task.id}` : undefined,
      );
    },
  });
  const [tavilyKey, tavilyBase] = [env('TAVILY_API_KEY'), env('TAVILY_BASE_URL')];
  const searchProvider =
    tavilyKey && tavilyBase ? createTavilySearch({ apiKey: tavilyKey, baseUrl: tavilyBase }) : undefined;
  if (!searchProvider) {
    console.log('[kero-server] keyword search disabled (missing TAVILY_API_KEY/TAVILY_BASE_URL)');
  }
  const tools = [
    createReadTool(dataDir),
    createWriteTool(dataDir),
    createEditTool(dataDir),
    createBashTool(dataDir),
    createQueryTool(bus),
    createScheduleTool(tasks),
    createSearchTool(searchProvider),
  ];
  const eventChannel: Channel = { name: 'sse', async send() {} };

  const docs = new DocStore({ dataDir, allowed: ['MEMORY.md', 'SOUL.md', 'RULES.md'] });
  const [jevKey, jevBase, jevModel] = [env('JEV_API_KEY'), env('JEV_BASE_URL'), env('JEV_MODEL')];
  const judge = jevKey && jevBase && jevModel ? createJevJudge({ apiKey: jevKey, baseUrl: jevBase, model: jevModel }) : undefined;
  const memory = judge ? new MemorySystem({ bus, judge, filePath: docs.resolvePath('MEMORY.md') }) : undefined;
  if (!memory) console.log('[kero-server] memory disabled (missing JEV_API_KEY/JEV_BASE_URL/JEV_MODEL)');

  const clients = new Set<ServerResponse>();
  const emitSse = (event: string, data: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(frame);
  };
  const approvals = new ApprovalQueue({
    onEvent: (event) => {
      emitSse('approval', event);
      if (event.state === 'requested') {
        void bus.emit({ type: 'approval.requested', source: 'kero-server', data: event.item });
      } else {
        void bus.emit({
          type: 'approval.resolved',
          source: 'kero-server',
          data: { id: event.id, decision: event.decision },
        });
      }
    },
  });

  const beforeToolCall = (call: { name: string; args: Record<string, unknown>; id: string }, tool: { name: string; kind: 'core' | 'extension'; description: string; parameters: Record<string, unknown>; execute: (args: Record<string, unknown>) => Promise<string> }) => {
    if (call.name === 'bash') {
      return approvals.request(call, tool);
    }
    if (call.name === 'write' || call.name === 'edit') {
      const rawPath = call.args['path'];
      if (typeof rawPath === 'string' && docs.isProtectedPath(resolve(dataDir, rawPath))) {
        return approvals.request(call, tool);
      }
    }
    return 'allow' as const;
  };

  const context = new ContextManager({
    bus,
    model,
    profileFiles: [docs.resolvePath('SOUL.md'), docs.resolvePath('RULES.md')],
    ...(memory ? { memory } : {}),
  });
  const agent = new Agent({ bus, model, channel: eventChannel, tools, context, beforeToolCall, ...(memory ? { memory } : {}) });
  agentRef = agent;
  await tasks.start();
  const pulse = createPetPulse({
    bus,
    model,
    channel: eventChannel,
    ...(judge ? { judge } : {}),
    ...(memory ? { memory } : {}),
  });
  pulse.start();
  const githubToken = env('GITHUB_TOKEN');
  const modules: ServerModule[] = [
    createInfoController({
      bus,
      model,
      channel: eventChannel,
      docs,
      emitSse,
      memoryFilePath: docs.resolvePath('MEMORY.md'),
      ...(githubToken ? { githubToken } : {}),
      ...(judge ? { judge } : {}),
      ...(memory ? { memory } : {}),
    }),
  ];

  const broadcast = (event: KeroEvent) => {
    const msg = toPublicMessage(event);
    if (!msg) return;
    const frame = `data: ${JSON.stringify(msg)}\n\n`;
    for (const c of clients) c.write(frame);
  };
  bus.on('agent.replied', broadcast);
  const pingTimer = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25_000);

  const deps: ServerDeps = {
    bus,
    agent,
    approvals,
    tasks,
    clients,
    emitSse,
    token: env('KERO_TOKEN'),
    corsOrigins,
    docs,
    checkHealth: createHealthChecker(sql, model, judge, searchProvider),
    getPulse: () => pulse.isEnabled,
    setPulse: (on) => {
      if (on) pulse.start();
      else pulse.stop();
      emitSse('pulse', { enabled: pulse.isEnabled });
    },
    triggerPulse: () => pulse.runOnce(),
    modules,
  };

  const server = createServer((req, res) => {
    handleRequest(req, res, deps).catch((err: unknown) => {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      console.error('[kero-server]', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal Server Error' });
    });
  });

  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, host, ok); });
  console.log(`[kero-server] http://${host}:${port}`);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    clearInterval(pingTimer);
    approvals.clear();
    tasks.stop();
    pulse.stop();
    for (const m of modules) m.stop();
    for (const c of clients) c.end();
    clients.clear();
    server.close(() => void sql.end({ timeout: 3 }).finally(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error('[kero-server]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
