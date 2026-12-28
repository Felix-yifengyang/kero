import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface DocStoreOptions {
  readonly dataDir: string;
  readonly allowed?: readonly string[];
  readonly maxBytes?: number;
}

const DOC_NAME_RE = /^[A-Za-z0-9_.-]+\.md$/;
const DEFAULT_MAX_BYTES = 256 * 1024;

function assertValidDocName(name: string): string {
  const trimmed = name.trim();
  if (!DOC_NAME_RE.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`无效文档名：${name}`);
  }
  return trimmed;
}

/** 框里统一 Markdown 文档存储：控制 data/*.md 的白名单登记、安全路径与写入上限。 */
export class DocStore {
  private readonly dataDir: string;
  private readonly maxBytes: number;
  private readonly allowed = new Set<string>();
  private readonly protectedPaths = new Set<string>();

  constructor(options: DocStoreOptions) {
    this.dataDir = resolve(options.dataDir);
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    for (const name of options.allowed ?? []) {
      this.register(name);
    }
  }

  register(name: string): string {
    const valid = assertValidDocName(name);
    this.allowed.add(valid);
    const full = resolve(this.dataDir, valid);
    this.protectedPaths.add(full.toLowerCase());
    return full;
  }

  has(name: string): boolean {
    return this.allowed.has(name);
  }

  resolvePath(name: string): string {
    if (!this.allowed.has(name)) {
      throw new Error(`未登记的文档：${name}`);
    }
    return resolve(this.dataDir, name);
  }

  isProtectedPath(filePath: string): boolean {
    return this.protectedPaths.has(resolve(filePath).toLowerCase());
  }

  async read(name: string): Promise<string> {
    const target = this.resolvePath(name);
    try {
      return await readFile(target, 'utf8');
    } catch (err: unknown) {
      if ((err as { code?: unknown } | null)?.code === 'ENOENT') return '';
      throw err;
    }
  }

  async write(name: string, content: string, maxBytes = this.maxBytes): Promise<void> {
    const target = this.resolvePath(name);
    const limit = Math.min(this.maxBytes, maxBytes);
    if (Buffer.byteLength(content, 'utf8') > limit) {
      throw new Error(`${name} 超过大小限制（${limit} 字节）`);
    }
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}
