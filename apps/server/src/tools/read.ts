import { readdir, readFile, stat } from 'node:fs/promises';
import type { Tool } from '@kero/shared';
import { readRequiredString, resolveSafePath } from './path-guard.ts';

const MAX_LINES = 800;
const MAX_BYTES = 64 * 1024;

function readOptionalLine(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`参数 ${key} 必须是大于等于 1 的整数`);
  }
  return value;
}

/** 核心原子工具 `read`：读取 data 目录内的文本文件或列出子目录内容。 */
export function createReadTool(dataDir: string): Tool {
  return {
    name: 'read',
    kind: 'core',
    description:
      '读取 Kero 数据目录（data/）内的文本文件，或列出目录内容。路径相对于 data/，不支持访问目录外的文件。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于 data/ 的文件或目录路径；传 "." 表示 data/ 根目录',
        },
        startLine: {
          type: 'number',
          description: '可选：起始行号（从 1 开始）',
        },
        endLine: {
          type: 'number',
          description: '可选：结束行号（包含）',
        },
      },
      required: ['path'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const rawPath = readRequiredString(args, 'path');
      const target = resolveSafePath(dataDir, rawPath);
      const info = await stat(target);

      if (info.isDirectory()) {
        const entries = await readdir(target, { withFileTypes: true });
        const list = entries
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
        return list.length > 0 ? list.join('\n') : '(空目录)';
      }

      const startLine = readOptionalLine(args, 'startLine') ?? 1;
      const endLine = readOptionalLine(args, 'endLine');
      const raw = await readFile(target, 'utf8');
      const allLines = raw.split(/\r?\n/);

      if (startLine > allLines.length) {
        return `（文件共 ${allLines.length} 行，起始行 ${startLine} 超出范围）`;
      }

      const last = Math.min(allLines.length, endLine ?? allLines.length, startLine + MAX_LINES - 1);
      let slice = allLines.slice(startLine - 1, last).join('\n');
      let truncated = last < (endLine ? Math.min(endLine, allLines.length) : allLines.length);

      if (Buffer.byteLength(slice, 'utf8') > MAX_BYTES) {
        slice = Buffer.from(slice, 'utf8').subarray(0, MAX_BYTES).toString('utf8');
        truncated = true;
      }

      return truncated
        ? `${slice}\n\n...（内容已截断，文件共 ${allLines.length} 行，可传 startLine/endLine 继续读）`
        : slice;
    },
  };
}
