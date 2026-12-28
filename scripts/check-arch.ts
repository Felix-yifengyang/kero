import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const ROOTS = ['packages', 'apps'];

interface Violation {
  file: string;
  line: number;
  message: string;
}

const violations: Violation[] = [];

function walk(dir: string): string[] {
  let files: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'target' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files = files.concat(walk(full));
    } else if (full.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files;
}

function checkFile(file: string): void {
  const rel = relative(ROOT, file).replaceAll('\\', '/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);

  lines.forEach((lineText, idx) => {
    const line = idx + 1;

    // 1. 禁止 index.ts 使用 export *
    if (rel.endsWith('/index.ts') && /^\s*export\s+\*/.test(lineText)) {
      violations.push({
        file: rel,
        line,
        message: '入口文件禁止使用 `export *`，请显式列出公开导出的符号。',
      });
    }

    // 2. 禁止在核心与契约层使用 any
    if (
      (rel.startsWith('packages/shared/') || rel.startsWith('packages/core/')) &&
      /(\b:\s*any\b|\bas\s+any\b|<any>|\bany\[\])/.test(lineText)
    ) {
      violations.push({
        file: rel,
        line,
        message: '禁止使用 `any`，请改用 `unknown` 并做运行时校验，或在 shared 中定义明确类型。',
      });
    }

    // 2b. 数据只由框里写入：禁止在 packages/core 与核心文件工具之外调用写文件 API
    if (
      !rel.startsWith('packages/core/') &&
      !rel.startsWith('apps/server/src/tools/') &&
      !/^\s*\/\//.test(lineText) &&
      /\b(?:writeFile|writeFileSync|appendFile|appendFileSync)\b/.test(lineText)
    ) {
      violations.push({
        file: rel,
        line,
        message: '数据只由框里写入：禁止在框外直接写文件，请通过 @kero/core 的 EventBus 或 DocStore 写入。',
      });
    }

    // 3. 检查 import / export from 语句
    const match = /^\s*(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/.exec(lineText);
    if (!match) return;
    const spec = match[1]!;

    checkImport(rel, file, line, spec);
  });
}

function checkImport(rel: string, file: string, line: number, spec: string): void {
  const isRelative = spec.startsWith('.');
  const targetRel = isRelative ? relative(ROOT, resolve(dirname(file), spec)).replaceAll('\\', '/') : '';

  // 规则 A：packages/shared 零外部依赖，只允许内部相对引用
  if (rel.startsWith('packages/shared/')) {
    if (!isRelative || !targetRel.startsWith('packages/shared/')) {
      violations.push({
        file: rel,
        line,
        message: `shared 禁止依赖外部包或跨包引用（"${spec}"）。shared 必须保持零外部依赖。`,
      });
    }
    return;
  }

  // 规则 B：packages/core 只允许 @kero/shared、node:* 或包内相对引用
  if (rel.startsWith('packages/core/')) {
    if (isRelative) {
      if (!targetRel.startsWith('packages/core/')) {
        violations.push({
          file: rel,
          line,
          message: `core 禁止通过相对路径越界引用（"${spec}"）。跨包请通过 @kero/shared 接口接入。`,
        });
      }
      return;
    }
    if (spec === '@kero/shared' || spec.startsWith('node:')) return;
    violations.push({
      file: rel,
      line,
      message: `core 禁止引入第三方包或厂商 SDK（"${spec}"）。请在 @kero/shared 定义接口，由 apps/server 实现并注入。`,
    });
    return;
  }

  // 规则 C：packages/client 保持通用，禁止依赖 @kero/core 或越界引用 apps/*
  if (rel.startsWith('packages/client/')) {
    if (isRelative && !targetRel.startsWith('packages/client/')) {
      violations.push({
        file: rel,
        line,
        message: `client 禁止跨包相对引用（"${spec}"）。`,
      });
      return;
    }
    if (spec === '@kero/core') {
      violations.push({
        file: rel,
        line,
        message: 'client 禁止直接依赖 @kero/core。',
      });
    }
  }
}

for (const root of ROOTS) {
  const fullRoot = join(ROOT, root);
  try {
    if (!statSync(fullRoot).isDirectory()) continue;
  } catch {
    continue;
  }
  for (const file of walk(fullRoot)) {
    checkFile(file);
  }
}

if (violations.length > 0) {
  console.error('❌ 架构检查未通过：\n');
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line} -> ${v.message}`);
  }
  process.exit(1);
}

console.log('✅ 架构检查通过');
