import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { EventBus } from '@kero/core';
import type { EventQuery, NewEvent } from '@kero/shared';
import { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3210;

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function loadRootEnv(): void {
  const envPath = resolve(import.meta.dirname, '../../..', '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`缺少环境变量 ${name}，请在项目根目录 .env 中配置`);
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

function parseNewEvent(body: unknown): NewEvent {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, '事件体必须是 JSON 对象');
  }
  const record = body as Record<string, unknown>;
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

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  bus: EventBus,
  token: string | undefined,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method ?? 'GET';

  if (method === 'GET' && url.pathname === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname !== '/events') {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }

  if (!checkAuth(req, token)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  if (method === 'POST') {
    const body = await readJsonBody(req);
    const event = parseNewEvent(body);
    const saved = await bus.emit(event);
    sendJson(res, 201, saved);
    return;
  }

  if (method === 'GET') {
    const filter = parseEventQuery(url.searchParams);
    const events = await bus.query(filter);
    sendJson(res, 200, { events });
    return;
  }

  sendJson(res, 405, { error: 'Method Not Allowed' });
}

async function main(): Promise<void> {
  loadRootEnv();
  const databaseUrl = requireEnv('DATABASE_URL');
  const host = process.env['KERO_HOST']?.trim() || DEFAULT_HOST;
  const port = parsePort(process.env['KERO_PORT']?.trim());
  const token = process.env['KERO_TOKEN']?.trim() || undefined;

  const sql = postgres(databaseUrl, {
    connect_timeout: 8,
    onnotice: () => {},
  });

  await initEventsTable(sql);
  const bus = new EventBus(new PostgresEventStore(sql));

  const server = createServer((req, res) => {
    handleRequest(req, res, bus, token).catch((err: unknown) => {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      console.error('[kero-server] 请求处理出错:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      }
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, () => resolveListen());
  });

  const authNote = token ? '已开启 Token 鉴权' : '未配置 KERO_TOKEN（仅限本机调试）';
  console.log(`[kero-server] 已启动：http://${host}:${port}（${authNote}）`);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close(() => {
      sql.end({ timeout: 3 }).finally(() => process.exit(0));
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[kero-server] 启动失败: ${message}`);
  process.exit(1);
});
