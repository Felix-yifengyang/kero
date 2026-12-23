import { readFile } from 'node:fs/promises';
import type { ChatMessage, KeroEvent, ModelProvider } from '@kero/shared';
import type { EventBus } from './event-bus.ts';
import type { MemorySystem } from './memory/index.ts';

export const DEFAULT_THREAD_ID = 'main';

export interface ContextManagerOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly systemPrompt?: string;
  readonly profileFiles?: readonly string[];
  readonly memory?: MemorySystem;
  readonly maxContextTokens?: number;
  readonly reserveTokens?: number;
  readonly keepRecentTokens?: number;
  readonly idleSplitMs?: number;
  readonly fetchLimit?: number;
}

interface TurnEntry {
  readonly id: string;
  readonly ts: number;
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

const MEMORY_SUMMARIZED = 'memory.summarized';
const COMPACT_PROMPT = [
  '你是对话压缩器。合并“旧摘要”与“新增对话”为简洁中文结构化摘要，仅输出正文：',
  '- 主题：...\n- 已定结论：...\n- 未决问题：...\n- 关键信息（文件/路径/数字/名称/约束）：...',
].join('\n');

export function estimateTokens(text: string): number {
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x4e00 && c <= 0x9fff) cjk++;
  }
  return text ? Math.max(1, Math.ceil(cjk * 0.7 + (text.length - cjk) * 0.25)) : 0;
}

const fmtTime = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false });

function eventThread(event: KeroEvent): string {
  const raw = typeof event.data === 'object' && event.data !== null ? (event.data as Record<string, unknown>)['threadId'] : undefined;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_THREAD_ID;
}

function toTurn(event: KeroEvent): TurnEntry | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const { text, spoke } = event.data as Record<string, unknown>;
  if (typeof text !== 'string' || !text) return undefined;
  if (event.type === 'user.said') return { id: event.id, ts: event.ts, role: 'user', content: text };
  if (event.type === 'agent.replied') return { id: event.id, ts: event.ts, role: 'assistant', content: text };
  if (event.type === 'pulse.ran' && spoke === true) return { id: event.id, ts: event.ts, role: 'assistant', content: `[Pulse] ${text}` };
  return undefined;
}

function tailWithinBudget(entries: readonly TurnEntry[], budget: number): TurnEntry[] {
  const out: TurnEntry[] = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    const cost = estimateTokens(e.content) + 4;
    if (out.length > 0 && used + cost > budget) break;
    out.push(e);
    used += cost;
  }
  return out.reverse();
}

/** 上下文管理器：稳定前缀吃缓存 + token 预算 + 空闲隐式切段 + 异步滚动摘要。 */
export class ContextManager {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly systemPrompt: string | undefined;
  private readonly profileFiles: readonly string[];
  private readonly memory: MemorySystem | undefined;
  private readonly maxTokens: number;
  private readonly reserveTokens: number;
  private readonly keepRecentTokens: number;
  private readonly idleSplitMs: number;
  private readonly fetchLimit: number;
  private compactChain: Promise<void> = Promise.resolve();

  constructor(options: ContextManagerOptions) {
    this.bus = options.bus;
    this.model = options.model;
    this.systemPrompt = options.systemPrompt;
    this.profileFiles = options.profileFiles ?? [];
    this.memory = options.memory;
    this.maxTokens = options.maxContextTokens ?? 24_000;
    this.reserveTokens = options.reserveTokens ?? 4_000;
    this.keepRecentTokens = options.keepRecentTokens ?? 6_000;
    this.idleSplitMs = options.idleSplitMs ?? 4 * 60 * 60_000;
    this.fetchLimit = options.fetchLimit ?? 200;
  }

  async buildMessages(userText: string, excludeId: string, threadId = DEFAULT_THREAD_ID, now = Date.now()): Promise<ChatMessage[]> {
    const [profiles, retrieved, summary, allTurns] = await Promise.all([
      this.loadProfiles(),
      this.memory ? this.memory.retrieveSplit(userText) : Promise.resolve({ pinned: '', relevant: '' }),
      this.loadSummary(threadId),
      this.loadTurns(threadId, excludeId, null),
    ]);

    const turns = summary ? allTurns.filter((t) => t.ts > summary.throughTs) : allTurns;
    const last = turns[turns.length - 1];
    const idleSplit = last !== undefined && now - last.ts > this.idleSplitMs;

    const stable = [...profiles];
    if (this.systemPrompt) stable.push(this.systemPrompt);
    if (retrieved.pinned) stable.push(retrieved.pinned);
    if (summary) stable.push(`历史对话摘要：\n${summary.text}`);

    const messages: ChatMessage[] = stable.length ? [{ role: 'system', content: stable.join('\n\n') }] : [];
    if (!idleSplit) {
      const budget = Math.max(
        0,
        Math.min(this.keepRecentTokens, this.maxTokens - this.reserveTokens - estimateTokens(stable.join('\n\n') + userText + retrieved.relevant)),
      );
      for (const t of tailWithinBudget(turns, budget)) messages.push({ role: t.role, content: t.content });
    }

    const dynamic = [`当前时间：${fmtTime(now)}`, retrieved.relevant].filter(Boolean).join('\n\n');
    messages.push({ role: 'user', content: `<context>\n${dynamic}\n</context>\n\n${userText}` });
    return messages;
  }

  maybeCompact(threadId = DEFAULT_THREAD_ID, now = Date.now()): Promise<void> {
    const task = this.compactChain.then(() => this.compactIfNeeded(threadId, now));
    this.compactChain = task.catch(() => {});
    return task;
  }

  private async compactIfNeeded(threadId: string, now: number): Promise<void> {
    const summary = await this.loadSummary(threadId);
    const turns = await this.loadTurns(threadId, undefined, summary?.throughTs ?? null);
    if (!turns.length) return;

    let idleCut = -1;
    for (let i = 1; i < turns.length; i++) {
      if (turns[i]!.ts - turns[i - 1]!.ts > this.idleSplitMs) idleCut = i;
    }
    if (idleCut === -1 && now - turns[turns.length - 1]!.ts > this.idleSplitMs) idleCut = turns.length;

    const total = turns.reduce((s, t) => s + estimateTokens(t.content) + 4, 0) + (summary ? estimateTokens(summary.text) : 0);
    let toCompact: TurnEntry[];
    if (idleCut > 0) {
      toCompact = turns.slice(0, idleCut);
    } else if (total >= Math.max(1_000, this.maxTokens - this.reserveTokens)) {
      const keepCount = Math.max(2, tailWithinBudget(turns, this.keepRecentTokens).length);
      if (turns.length <= keepCount) return;
      toCompact = turns.slice(0, turns.length - keepCount);
    } else {
      return;
    }

    const transcript = toCompact.map((t) => `[${fmtTime(t.ts)}] ${t.role === 'user' ? '用户' : 'Kero'}：${t.content}`).join('\n');
    const body = [summary ? `旧摘要：\n${summary.text}` : '', `新增对话：\n${transcript}`].filter(Boolean).join('\n\n');
    const text = (await this.model.chat([{ role: 'system', content: COMPACT_PROMPT }, { role: 'user', content: body }], { temperature: 0.2 })).content.trim();
    if (!text) return;

    await this.bus.emit({
      type: MEMORY_SUMMARIZED,
      source: 'kero-context',
      ts: now,
      data: { threadId, text, throughTs: toCompact[toCompact.length - 1]!.ts, count: (summary?.count ?? 0) + toCompact.length },
    });
  }

  private async loadSummary(threadId: string): Promise<{ text: string; throughTs: number; count: number } | null> {
    const events = await this.bus.query({ type: MEMORY_SUMMARIZED, order: 'desc', limit: 20 });
    for (const e of events) {
      if (eventThread(e) !== threadId || typeof e.data !== 'object' || e.data === null) continue;
      const { text, throughTs, count } = e.data as Record<string, unknown>;
      if (typeof text === 'string' && text.trim() && typeof throughTs === 'number' && Number.isFinite(throughTs)) {
        return { text: text.trim(), throughTs, count: typeof count === 'number' && Number.isFinite(count) ? count : 0 };
      }
    }
    return null;
  }

  private async loadTurns(threadId: string, excludeId: string | undefined, afterTs: number | null): Promise<TurnEntry[]> {
    const q = { ...(afterTs !== null ? { since: afterTs + 1 } : {}), order: 'desc' as const, limit: this.fetchLimit };
    const [u, a, p] = await Promise.all([
      this.bus.query({ ...q, type: 'user.said' }),
      this.bus.query({ ...q, type: 'agent.replied' }),
      this.bus.query({ ...q, type: 'pulse.ran' }),
    ]);
    return [...u, ...a, ...p]
      .filter((e) => e.id !== excludeId && eventThread(e) === threadId)
      .sort((x, y) => x.ts - y.ts || x.id.localeCompare(y.id))
      .flatMap((e) => {
        const t = toTurn(e);
        return t ? [t] : [];
      });
  }

  private async loadProfiles(): Promise<string[]> {
    const blocks: string[] = [];
    for (const p of this.profileFiles) {
      try {
        const text = (await readFile(p, 'utf8')).trim();
        if (text) blocks.push(text);
      } catch (err: unknown) {
        if ((err as { code?: unknown } | null)?.code !== 'ENOENT') throw err;
      }
    }
    return blocks;
  }
}
