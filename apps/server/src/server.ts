import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import postgres from 'postgres';
import {
  Agent,
  ContextManager,
  createQueryTool,
  EventBus,
  MemorySystem,
  Pulse,
} from '@kero/core';
import type { Channel, EventQuery, KeroEvent, NewEvent } from '@kero/shared';
import { createDeepSeekModel } from './deepseek.ts';
import { createJevJudge } from './jev.ts';
import { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';
import { createEditTool } from './tools/edit.ts';
import { createReadTool } from './tools/read.ts';
import { createWriteTool } from './tools/write.ts';
import { createSearchTool } from './extensions/search.ts';

const ROOT_DIR = resolve(import.meta.dirname, '../../..');
const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3210;
const SSE_PING_MS = 25_000;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function loadRootEnv(): void {
  const envPath = resolve(ROOT_DIR, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`缺少环境变量 ${name}`);
  }
  return value;
}

function parsePort(raw: string | undefined): number {
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`KERO_PORT 无效：${raw}`);
  }
  return port;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function checkAuth(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return false;
  const provided = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, '请求体超过 64KB 限制');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    throw new HttpError(400, '请求体不能为空');
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function parseObjectBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, '请求体必须是 JSON 对象');
  }
  return body as Record<string, unknown>;
}

function parseNewEvent(body: unknown): NewEvent {
  const record = parseObjectBody(body);
  const { type, source, data, ts, cause } = record;

  if (typeof type !== 'string' || !type.trim()) {
    throw new HttpError(400, 'type 必须是非空字符串');
  }
  if (typeof source !== 'string' || !source.trim()) {
    throw new HttpError(400, 'source 必须是非空字符串');
  }
  if (!('data' in record)) {
    throw new HttpError(400, '缺少 data 字段');
  }
  if (ts !== undefined && (typeof ts !== 'number' || !Number.isFinite(ts))) {
    throw new HttpError(400, 'ts 必须是有限数字（毫秒时间戳）');
  }
  if (cause !== undefined && (typeof cause !== 'string' || !cause.trim())) {
    throw new HttpError(400, 'cause 必须是非空字符串');
  }

  return {
    type: type.trim(),
    source: source.trim(),
    data,
    ...(ts !== undefined ? { ts } : {}),
    ...(cause !== undefined ? { cause: cause.trim() } : {}),
  };
}

function parseOptionalNumber(params: URLSearchParams, name: string): number | undefined {
  const raw = params.get(name);
  if (raw === null || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new HttpError(400, `查询参数 ${name} 必须是数字`);
  }
  return value;
}

function parseEventQuery(params: URLSearchParams): EventQuery {
  const type = params.get('type')?.trim() || undefined;
  const source = params.get('source')?.trim() || undefined;
  const since = parseOptionalNumber(params, 'since');
  const until = parseOptionalNumber(params, 'until');
  const limit = parseOptionalNumber(params, 'limit');
  const orderRaw = params.get('order')?.trim();

  if (orderRaw && orderRaw !== 'asc' && orderRaw !== 'desc') {
    throw new HttpError(400, '查询参数 order 只能是 asc 或 desc');
  }

  return {
    ...(type !== undefined ? { type } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(orderRaw === 'asc' || orderRaw === 'desc' ? { order: orderRaw } : {}),
  };
}

function readSpokenText(event: KeroEvent): string | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const record = event.data as Record<string, unknown>;
  if (event.type === 'pulse.ran' && record['spoke'] !== true) return undefined;
  return typeof record['text'] === 'string' ? record['text'] : undefined;
}

function isAllowedCorsOrigin(origin: string, allowList: readonly string[]): boolean {
  if (allowList.length > 0) {
    return allowList.includes('*') || allowList.includes(origin);
  }
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    if (host === 'tauri.localhost') {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    }
    return false;
  } catch {
    return false;
  }
}

function applyCors(
  req: IncomingMessage,
  res: ServerResponse,
  allowList: readonly string[],
): boolean {
  const origin = req.headers.origin;
  if (!origin || !isAllowedCorsOrigin(origin, allowList)) {
    return false;
  }
  res.setHeader('Access-Control-Allow-Origin', allowList.includes('*') ? '*' : origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  return true;
}

interface ServerDeps {
  readonly bus: EventBus;
  readonly agent: Agent;
  readonly pulse: Pulse;
  readonly clients: Set<ServerResponse>;
  readonly token: string | undefined;
  readonly corsOrigins: readonly string[];
  readonly getPulseEnabled: () => boolean;
  readonly setPulseEnabled: (enabled: boolean) => void;
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ServerDeps,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';

  applyCors(req, res, deps.corsOrigins);
  if (method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  const knownPaths = new Set(['/events', '/chat', '/stream', '/pulse']);
  if (!knownPaths.has(url.pathname)) {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }

  if (!checkAuth(req, deps.token)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  if (url.pathname === '/events') {
    if (method === 'POST') {
      const event = parseNewEvent(await readJsonBody(req));
      const saved = await deps.bus.emit(event);
      sendJson(res, 201, saved);
      return;
    }
    if (method === 'GET') {
      const events = await deps.bus.query(parseEventQuery(url.searchParams));
      sendJson(res, 200, { events });
      return;
    }
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (url.pathname === '/chat') {
    if (method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }
    const record = parseObjectBody(await readJsonBody(req));
    const text = record['text'];
    const source = record['source'];
    const threadId = record['threadId'];
    if (typeof text !== 'string' || !text.trim()) {
      throw new HttpError(400, 'text 必须是非空字符串');
    }
    if (source !== undefined && (typeof source !== 'string' || !source.trim())) {
      throw new HttpError(400, 'source 必须是非空字符串');
    }
    if (threadId !== undefined && (typeof threadId !== 'string' || !threadId.trim())) {
      throw new HttpError(400, 'threadId 必须是非空字符串');
    }
    const reply = await deps.agent.handleMessage(
      text.trim(),
      typeof source === 'string' ? source.trim() : 'user',
      typeof threadId === 'string' ? threadId.trim() : undefined,
    );
    sendJson(res, 200, { reply });
    return;
  }

  if (url.pathname === '/pulse') {
    if (method === 'GET') {
      sendJson(res, 200, { enabled: deps.getPulseEnabled() });
      return;
    }
    if (method === 'POST') {
      const record = parseObjectBody(await readJsonBody(req));
      const enabled = record['enabled'];
      if (typeof enabled !== 'boolean') {
        throw new HttpError(400, 'enabled 必须是布尔值');
      }
      deps.setPulseEnabled(enabled);
      sendJson(res, 200, { enabled: deps.getPulseEnabled() });
      return;
    }
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (method !== 'GET') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
  });
  res.write(': ok\n\n');
  deps.clients.add(res);
  req.on('close', () => {
    deps.clients.delete(res);
  });
}

async function main(): Promise<void> {
  loadRootEnv();
  const databaseUrl = requireEnv('DATABASE_URL');
  const apiKey = requireEnv('DEEPSEEK_API_KEY');
  const modelName = process.env['DEEPSEEK_MODEL']?.trim() || undefined;
  const baseUrl = process.env['DEEPSEEK_BASE_URL']?.trim() || undefined;
  const dataDir = process.env['KERO_DATA_DIR']?.trim() || resolve(ROOT_DIR, 'data');
  const host = process.env['KERO_HOST']?.trim() || DEFAULT_HOST;
  const port = parsePort(process.env['KERO_PORT']?.trim());
  const token = process.env['KERO_TOKEN']?.trim() || undefined;
  const jevApiKey = process.env['JEV_API_KEY']?.trim() || undefined;
  const jevBaseUrl = process.env['TYPESAFE_BASE_URL']?.trim() || undefined;
  const jevModel = process.env['JEV_MODEL']?.trim() || undefined;
  const corsOrigins = (process.env['KERO_CORS_ORIGIN'] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  const sql = postgres(databaseUrl, {
    connect_timeout: 8,
    onnotice: () => {},
  });

  await initEventsTable(sql);
  const bus = new EventBus(new PostgresEventStore(sql));
  const model = createDeepSeekModel({
    apiKey,
    ...(modelName ? { model: modelName } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  });

  const coreTools = [
    createReadTool(dataDir),
    createWriteTool(dataDir),
    createEditTool(dataDir),
  ];
  const extensions = [createQueryTool(bus), createSearchTool()];
  const tools = [...coreTools, ...extensions];

  // 新消息通过 EventBus 订阅统一推给 SSE，这里保持空出口避免重复发送。
  const eventChannel: Channel = {
    name: 'sse',
    async send(): Promise<void> {},
  };

  const memory =
    jevApiKey && jevBaseUrl && jevModel
      ? new MemorySystem({
          bus,
          judge: createJevJudge({
            apiKey: jevApiKey,
            baseUrl: jevBaseUrl,
            model: jevModel,
          }),
          filePath: resolve(dataDir, 'MEMORY.md'),
        })
      : undefined;
  if (!memory) {
    console.log('[kero-server] memory disabled (missing JEV_API_KEY/TYPESAFE_BASE_URL/JEV_MODEL)');
  }

  const context = new ContextManager({
    bus,
    model,
    profileFiles: [resolve(dataDir, 'SOUL.md'), resolve(dataDir, 'RULES.md')],
    ...(memory ? { memory } : {}),
  });

  const agent = new Agent({
    bus,
    model,
    channel: eventChannel,
    tools,
    context,
    ...(memory ? { memory } : {}),
  });

  const pulse = new Pulse({
    bus,
    model,
    channel: eventChannel,
    tools,
  });

  const clients = new Set<ServerResponse>();
  const broadcast = (event: KeroEvent): void => {
    const text = readSpokenText(event);
    if (text === undefined) return;
    const frame = `data: ${JSON.stringify({ id: event.id, ts: event.ts, type: event.type, text })}\n\n`;
    for (const client of clients) {
      client.write(frame);
    }
  };
  bus.on('agent.replied', broadcast);
  bus.on('pulse.ran', broadcast);

  const pingTimer = setInterval(() => {
    for (const client of clients) {
      client.write(': ping\n\n');
    }
  }, SSE_PING_MS);

  let pulseEnabled = false;
  const deps: ServerDeps = {
    bus,
    agent,
    pulse,
    clients,
    token,
    corsOrigins,
    getPulseEnabled: () => pulseEnabled,
    setPulseEnabled: (enabled: boolean) => {
      pulseEnabled = enabled;
      if (enabled) pulse.start();
      else pulse.stop();
    },
  };

  const server = createServer((req, res) => {
    handleRequest(req, res, deps).catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      console.error('[kero-server]', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      }
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => resolveListen());
  });

  console.log(`[kero-server] http://${host}:${port}`);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    clearInterval(pingTimer);
    pulse.stop();
    for (const client of clients) client.end();
    clients.clear();
    server.close(() => {
      sql.end({ timeout: 3 }).finally(() => process.exit(0));
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error('[kero-server]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
