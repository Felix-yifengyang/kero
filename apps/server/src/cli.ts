import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

function loadRootEnv(): void {
  const envPath = resolve(import.meta.dirname, '../../..', '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

async function sendChat(serverUrl: string, token: string | undefined, text: string): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${serverUrl}/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(120_000),
  });

  const body = (await res.json()) as { reply?: unknown; error?: unknown };
  if (!res.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
  }
  if (typeof body.reply !== 'string') {
    throw new Error('响应格式异常');
  }
  return body.reply;
}

async function main(): Promise<void> {
  loadRootEnv();
  const serverUrl = (process.env['KERO_SERVER_URL']?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');
  const token = process.env['KERO_TOKEN']?.trim() || undefined;
  const rl = createInterface({ input: stdin, output: stdout });

  try {
    stdout.write(`Kero CLI → ${serverUrl}\n\n`);
    while (true) {
      let line: string;
      try {
        line = await rl.question('你> ');
      } catch {
        break;
      }

      const text = line.trim();
      if (!text) continue;
      if (text === 'exit' || text === 'quit') break;

      try {
        const reply = await sendChat(serverUrl, token, text);
        stdout.write(`\nKero> ${reply}\n\n`);
      } catch (err: unknown) {
        stdout.write(`\n[error] ${err instanceof Error ? err.message : String(err)}\n\n`);
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((err: unknown) => {
  console.error('[kero-cli]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
