import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import postgres from 'postgres';
import { Agent, createQueryTool, EventBus } from '@kero/core';
import type { Channel } from '@kero/shared';
import { createDeepSeekModel } from './deepseek.ts';
import { initEventsTable, PostgresEventStore } from './postgres-event-store.ts';
import { createEditTool } from './tools/edit.ts';
import { createReadTool } from './tools/read.ts';
import { createSearchTool } from './tools/search.ts';
import { createWriteTool } from './tools/write.ts';

const ROOT_DIR = resolve(import.meta.dirname, '../../..');

function loadRootEnv(): void {
  const envPath = resolve(ROOT_DIR, '.env');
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
  const dataDir = process.env['KERO_DATA_DIR']?.trim() || resolve(ROOT_DIR, 'data');

  const sql = postgres(databaseUrl, {
    connect_timeout: 8,
    onnotice: () => {},
  });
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

    const tools = [
      createQueryTool(bus),
      createReadTool(dataDir),
      createWriteTool(dataDir),
      createEditTool(dataDir),
      createSearchTool(),
    ];

    const nowText = new Date().toLocaleString('zh-CN', { hour12: false });
    const agent = new Agent({
      bus,
      model,
      channel: consoleChannel,
      tools,
      systemPrompt: [
        `你是 Kero，简洁、自然地用中文和用户对话。启动时间：${nowText}（东八区）。`,
        '可用工具：query（查内部事件记录）、read/write/edit（读写 data/ 目录内的文件）、search（抓取 http/https 网页正文）。',
      ].join('\n'),
    });

    const toolNames = tools.map((t) => t.name).join(' / ');
    stdout.write(`Kero 已就绪（模型：${model.name}，已加载工具：${toolNames}）。输入 exit 退出。\n\n`);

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
