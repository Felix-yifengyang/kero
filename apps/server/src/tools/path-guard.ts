import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

/** 将工具传入的相对路径限制在 dataDir 内，防止越界读写。 */
export function resolveSafePath(rootDir: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('文件路径无效');
  }

  const rootResolved = resolve(rootDir);
  const target = resolve(rootResolved, trimmed);
  const rel = relative(rootResolved, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`禁止访问数据目录以外的路径：${rawPath}`);
  }

  // 若根目录和目标（或最近已存在的父目录）存在，进一步校验符号链接未越界。
  if (existsSync(rootResolved)) {
    const realRoot = realpathSync(rootResolved);
    let probe = target;
    while (!existsSync(probe)) {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (existsSync(probe)) {
      const realProbe = realpathSync(probe);
      const realRel = relative(realRoot, realProbe);
      if (realRel.startsWith('..') || isAbsolute(realRel)) {
        throw new Error(`禁止通过符号链接访问数据目录以外的路径：${rawPath}`);
      }
    }
  }

  return target;
}

export function readRequiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') {
    throw new Error(`参数 ${key} 必须是字符串`);
  }
  return value;
}
