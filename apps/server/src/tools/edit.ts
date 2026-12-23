import { readFile, writeFile } from 'node:fs/promises';
import type { Tool } from '@kero/shared';
import { readRequiredString, resolveSafePath } from './path-guard.ts';

/** 核心原子工具 `edit`：精准替换 data 目录内文本文件中的唯一一段内容。 */
export function createEditTool(dataDir: string): Tool {
  return {
    name: 'edit',
    kind: 'core',
    description:
      '精准修改 Kero 数据目录（data/）内的文本文件。oldText 必须在文件中恰好出现一次，避免误改多处。',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: '相对于 data/ 的文件路径',
        },
        oldText: {
          type: 'string',
          description: '要被替换的原文片段（必须精确匹配且在文件中唯一）',
        },
        newText: {
          type: 'string',
          description: '替换后的新文本',
        },
      },
      required: ['path', 'oldText', 'newText'],
    },
    async execute(args: Record<string, unknown>): Promise<string> {
      const rawPath = readRequiredString(args, 'path');
      const oldText = readRequiredString(args, 'oldText');
      const newText = readRequiredString(args, 'newText');

      if (!oldText) {
        throw new Error('oldText 不能为空');
      }

      const target = resolveSafePath(dataDir, rawPath);
      const original = await readFile(target, 'utf8');
      const firstIndex = original.indexOf(oldText);
      if (firstIndex === -1) {
        throw new Error(`在 ${rawPath} 中找不到匹配的 oldText`);
      }
      if (original.indexOf(oldText, firstIndex + oldText.length) !== -1) {
        throw new Error(`oldText 在 ${rawPath} 中出现多次，请提供更多上下文以保证唯一`);
      }

      const updated =
        original.slice(0, firstIndex) + newText + original.slice(firstIndex + oldText.length);
      await writeFile(target, updated, 'utf8');
      return `已编辑 ${rawPath}`;
    },
  };
}
