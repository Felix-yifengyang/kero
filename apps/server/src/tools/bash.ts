import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import type { Tool } from '@kero/shared';
import { readRequiredString } from './path-guard.ts';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

function runShell(command: string, cwd: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const bin = isWin ? 'powershell.exe' : '/bin/sh';
    const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command];
    const child = spawn(bin, args, { cwd, windowsHide: true });

    let totalBytes = 0;
    let truncated = false;
    const chunks: Buffer[] = [];
    const append = (chunk: Buffer) => {
      if (truncated) return;
      const remain = MAX_OUTPUT_BYTES - totalBytes;
      if (chunk.length > remain) {
        chunks.push(chunk.subarray(0, remain));
        totalBytes = MAX_OUTPUT_BYTES;
        truncated = true;
      } else {
        chunks.push(chunk);
        totalBytes += chunk.length;
      }
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      const output = Buffer.concat(chunks).toString('utf8').trim();
      const suffix = truncated ? '\n...（输出超过 256KB 已截断）' : '';
      if (timedOut) {
        resolve(`命令超时（${timeoutMs / 1000}s）\n${output}${suffix}`.trim());
        return;
      }
      resolve(`[exit ${code ?? -1}]${output ? `\n${output}` : ''}${suffix}`);
    });
  });
}

/** 核心原子工具 `bash`：在指定工作目录执行 shell 命令（由调用方钩子强制审批）。 */
export function createBashTool(defaultCwd: string): Tool {
  return {
    name: 'bash',
    kind: 'core',
    description: '执行本机 shell 命令（Windows 使用 PowerShell，Unix 使用 sh），默认工作目录为 data/。每次执行需经用户审批。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令字符串' },
        timeoutSeconds: { type: 'number', description: '可选：超时秒数（默认 30，最大 120）' },
      },
      required: ['command'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const command = readRequiredString(args, 'command').trim();
      if (!command) throw new Error('command 不能为空');
      const rawTimeout = args['timeoutSeconds'];
      let timeoutMs = DEFAULT_TIMEOUT_MS;
      if (rawTimeout !== undefined && rawTimeout !== null) {
        if (typeof rawTimeout !== 'number' || !Number.isFinite(rawTimeout) || rawTimeout <= 0) {
          throw new Error('timeoutSeconds 必须是正数');
        }
        timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.round(rawTimeout * 1000));
      }
      await mkdir(defaultCwd, { recursive: true });
      return runShell(command, defaultCwd, timeoutMs);
    },
  };
}
