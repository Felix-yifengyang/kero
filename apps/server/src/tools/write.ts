import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Tool } from '@kero/shared';
import { readRequiredString, resolveSafePath } from './path-guard.ts';

const MAX_WRITE_BYTES = 1024 * 1024;

/** 核心原子工具 `write`：在 data 目录内创建或覆盖文本文件。 */
export function createWriteTool(dataDir: string): Tool {
  return {
    name: 'write',
    kind: 'core',
    description:
      '在 Kero 数据目录（data/）内新建或覆盖文本文件（自动创建父目录）。路径相对于 data/。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于 data/ 的文件路径（如 notes/idea.md）',
        },
        content: {
          type: 'string',
          description: '要写入的完整文本内容',
        },
      },
      required: ['path', 'content'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const rawPath = readRequiredString(args, 'path');
      const content = readRequiredString(args, 'content');
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes > MAX_WRITE_BYTES) {
        throw new Error(`写入内容超过 1MB 上限（当前 ${bytes} 字节）`);
      }

      const target = resolveSafePath(dataDir, rawPath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
      return `已写入 ${rawPath}（${bytes} 字节）`;
    },
  };
}
