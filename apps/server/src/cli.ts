import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import postgres from 'postgres';
import { Agent, EventBus } from '@kero/core';
import type { Channel } from '@kero/shared';
import { createDeepSeekModel } from './deepseek.ts';
import { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';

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

const consoleChannel: Channel = {
  name: 'cli',
  async send(content: string): Promise<void> {
    stdout.write(`\nKero> ${content}\n\n`);
  },
};

async function main(): Promise<void> {
  loadRootEnv();
  const databaseUrl = requireEnv('DATABASE_URL');
  const apiKey = requireEnv('DEEPSEEK_API_KEY');
  const modelName = process.env['DEEPSEEK_MODEL']?.trim() || undefined;
  const baseUrl = process.env['DEEPSEEK_BASE_URL']?.trim() || undefined;

  const sql = postgres(databaseUrl, { connect_timeout: 8 });
  const rl = createInterface({ input: stdin, output: stdout });

  try {
    await initEventsTable(sql);
    const store = new PostgresEventStore(sql);
    const bus = new EventBus(store);
    const model = createDeepSeekModel({
      apiKey,
      ...(modelName ? { model: modelName } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    });

    const agent = new Agent({
      bus,
      model,
      channel: consoleChannel,
      systemPrompt: '你是 Kero，简洁、自然地用中文和用户对话。',
    });

    stdout.write(`Kero 已就绪（模型：${model.name}）。输入 exit 退出。\n\n`);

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
        await agent.handleMessage(text);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        stdout.write(`\n[出错] ${message}\n\n`);
      }
    }
  } finally {
    rl.close();
    await sql.end({ timeout: 3 });
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[kero] 启动失败: ${message}`);
  process.exit(1);
});
