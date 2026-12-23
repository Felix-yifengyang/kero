import { readFile } from 'node:fs/promises';
import type { ChatMessage, KeroEvent, ModelProvider } from '@kero/shared';
import type { EventBus } from './event-bus.ts';
import type { MemorySystem, RetrievedMemory } from './memory/index.ts';

export const DEFAULT_THREAD_ID = 'main';

export interface ContextManagerOptions {
  readonly bus: EventBus;
  readonly model: ModelProvider;
  readonly systemPrompt?: string;
  /** 常驻 Markdown 文件（SOUL.md / RULES.md），每轮读取并放在 system 稳定前缀 */
  readonly profileFiles?: readonly string[];
  readonly memory?: MemorySystem;
  /** 最大上下文预算（粗估 token），默认 24000 */
  readonly maxContextTokens?: number;
  /** 预留给输出与工具调用的 token，默认 4000 */
  readonly reserveTokens?: number;
  /** 尽量保留的近期原文 token，默认 6000 */
  readonly keepRecentTokens?: number;
  /** 超过该空闲时长视为隐式新段（毫秒），默认 4 小时 */
  readonly idleSplitMs?: number;
  /** 每次查询事件上限，防止异常全表扫描，默认 200 */
  readonly fetchLimit?: number;
}

interface SummaryState {
  readonly text: string;
  readonly throughTs: number;
  readonly count: number;
}

interface TurnEntry {
  readonly id: string;
  readonly ts: number;
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

const MEMORY_SUMMARIZED = 'memory.summarized';
const USER_SAID = 'user.said';
const AGENT_REPLIED = 'agent.replied';
const PULSE_RAN = 'pulse.ran';

const DEFAULT_MAX_CONTEXT_TOKENS = 24_000;
const DEFAULT_RESERVE_TOKENS = 4_000;
const DEFAULT_KEEP_RECENT_TOKENS = 6_000;
const DEFAULT_IDLE_SPLIT_MS = 4 * 60 * 60_000;
const DEFAULT_FETCH_LIMIT = 200;

const COMPACT_SYSTEM_PROMPT = [
  '你是对话压缩器。请把“旧摘要（如有）”与“新增对话”合并成简洁、高保真的中文结构化摘要，供后续对话续接上下文。',
  '按以下 4 项输出（无内容可省略，不要废话）：',
  '- 主题：...',
  '- 已定结论：...',
  '- 未决问题：...',
  '- 关键信息（文件/路径/数字/名称/约束）：...',
  '去掉纯寒暄和重复表述。只输出摘要正文。',
].join('\n');

/** 粗估 token（零外部依赖）：中文按 ~0.7 token/字，其余按 ~0.25 token/字符。 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
    else other += 1;
  }
  return Math.max(1, Math.ceil(cjk * 0.7 + other * 0.25));
}

function readEventThreadId(event: KeroEvent): string {
  if (typeof event.data === 'object' && event.data !== null && 'threadId' in event.data) {
    const raw = (event.data as { threadId: unknown }).threadId;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return DEFAULT_THREAD_ID;
}

function toTurnEntry(event: KeroEvent): TurnEntry | undefined {
  if (typeof event.data !== 'object' || event.data === null) return undefined;
  const record = event.data as Record<string, unknown>;
  const text = record['text'];
  if (typeof text !== 'string' || !text) return undefined;

  if (event.type === USER_SAID) {
    return { id: event.id, ts: event.ts, role: 'user', content: text };
  }
  if (event.type === AGENT_REPLIED) {
    return { id: event.id, ts: event.ts, role: 'assistant', content: text };
  }
  if (event.type === PULSE_RAN && record['spoke'] === true) {
    return { id: event.id, ts: event.ts, role: 'assistant', content: `[Pulse] ${text}` };
  }
  return undefined;
}

function readSummaryState(events: readonly KeroEvent[], threadId: string): SummaryState | null {
  for (const event of events) {
    if (readEventThreadId(event) !== threadId) continue;
    if (typeof event.data !== 'object' || event.data === null) continue;
    const record = event.data as Record<string, unknown>;
    const text = record['text'];
    const throughTs = record['throughTs'];
    const count = record['count'];
    if (
      typeof text === 'string' &&
      text.trim() &&
      typeof throughTs === 'number' &&
      Number.isFinite(throughTs)
    ) {
      return {
        text: text.trim(),
        throughTs,
        count: typeof count === 'number' && Number.isFinite(count) ? count : 0,
      };
    }
  }
  return null;
}

function selectRecentWithinBudget(entries: readonly TurnEntry[], budgetTokens: number): TurnEntry[] {
  if (entries.length === 0 || budgetTokens <= 0) return [];
  const selected: TurnEntry[] = [];
  let used = 0;

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    const cost = estimateTokens(entry.content) + 4;
    if (selected.length > 0 && used + cost > budgetTokens) break;
    selected.push(entry);
    used += cost;
  }

  return selected.reverse();
}

function formatTimeLabel(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

/**
 * 上下文管理器（对齐 Pi 预算模型 + Prompt Cache 友好顺序 + Muse 主对话隐式分段）：
 * - 稳定前缀：SOUL.md + RULES.md + 常驻偏好 + 滚动摘要
 * - 近期原文：按 keepRecentTokens 保留（含开口的 Pulse），超过 idleSplitMs 自动切段
 * - 动态尾部：检索门动态片段 + 当前时间 + 当前用户消息
 */
export class ContextManager {
  private readonly bus: EventBus;
  private readonly model: ModelProvider;
  private readonly systemPrompt: string | undefined;
  private readonly profileFiles: readonly string[];
  private readonly memory: MemorySystem | undefined;
  private readonly maxContextTokens: number;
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
    this.maxContextTokens = options.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS;
    this.reserveTokens = options.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
    this.keepRecentTokens = options.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS;
    this.idleSplitMs = options.idleSplitMs ?? DEFAULT_IDLE_SPLIT_MS;
    this.fetchLimit = options.fetchLimit ?? DEFAULT_FETCH_LIMIT;
  }

  async buildMessages(
    userText: string,
    excludeEventId: string,
    threadId = DEFAULT_THREAD_ID,
    now = Date.now(),
  ): Promise<ChatMessage[]> {
    const emptyMemory: RetrievedMemory = { pinned: '', relevant: '' };
    const [profileBlocks, retrieved, summary, turns] = await Promise.all([
      this.loadProfileBlocks(),
      this.memory ? this.memory.retrieveSplit(userText) : Promise.resolve(emptyMemory),
      this.loadLatestSummary(threadId),
      this.loadUnsummarizedTurns(threadId, excludeEventId, null),
    ]);

    const actualTurns = summary
      ? turns.filter((turn) => turn.ts > summary.throughTs)
      : turns;

    const lastTurn = actualTurns[actualTurns.length - 1];
    const idleSplit = lastTurn !== undefined && now - lastTurn.ts > this.idleSplitMs;

    const stableParts: string[] = [...profileBlocks];
    if (this.systemPrompt) stableParts.push(this.systemPrompt);
    if (retrieved.pinned) stableParts.push(retrieved.pinned);
    if (summary) stableParts.push(`历史对话摘要：\n${summary.text}`);

    const messages: ChatMessage[] = [];
    if (stableParts.length > 0) {
      messages.push({ role: 'system', content: stableParts.join('\n\n') });
    }

    // 发生长时间空闲切段时，不再塞入上一段整坨原文，仅靠摘要和记忆衔接。
    if (!idleSplit) {
      const recentBudget = Math.max(
        0,
        Math.min(
          this.keepRecentTokens,
          this.maxContextTokens -
            this.reserveTokens -
            estimateTokens(stableParts.join('\n\n')) -
            estimateTokens(userText) -
            estimateTokens(retrieved.relevant),
        ),
      );
      const recent = selectRecentWithinBudget(actualTurns, recentBudget);
      for (const turn of recent) {
        messages.push({ role: turn.role, content: turn.content });
      }
    }

    const dynamicParts: string[] = [`当前时间：${formatTimeLabel(now)}`];
    if (retrieved.relevant) dynamicParts.push(retrieved.relevant);
    const currentContent = `<context>\n${dynamicParts.join('\n\n')}\n</context>\n\n${userText}`;
    messages.push({ role: 'user', content: currentContent });

    return messages;
  }

  /** 回复完成后异步检查是否需要压缩（token 超阈值或出现空闲分段）。 */
  maybeCompact(threadId = DEFAULT_THREAD_ID, now = Date.now()): Promise<void> {
    const task = this.compactChain.then(async () => {
      await this.runCompactIfNeeded(threadId, now);
    });
    this.compactChain = task.catch(() => {});
    return task;
  }

  private async runCompactIfNeeded(threadId: string, now: number): Promise<void> {
    const summary = await this.loadLatestSummary(threadId);
    const turns = await this.loadUnsummarizedTurns(threadId, undefined, summary?.throughTs ?? null);
    if (turns.length === 0) return;

    const triggerTokens = Math.max(1_000, this.maxContextTokens - this.reserveTokens);
    const totalTurnTokens = turns.reduce((sum, turn) => sum + estimateTokens(turn.content) + 4, 0);
    const summaryTokens = summary ? estimateTokens(summary.text) : 0;

    // 检查是否存在 > idleSplitMs 的时间断层：有则把断层之前的旧段全部收进摘要。
    let idleCutIndex = -1;
    for (let i = 1; i < turns.length; i++) {
      if (turns[i]!.ts - turns[i - 1]!.ts > this.idleSplitMs) {
        idleCutIndex = i;
      }
    }
    if (idleCutIndex === -1 && turns.length > 0 && now - turns[turns.length - 1]!.ts > this.idleSplitMs) {
      idleCutIndex = turns.length;
    }

    let toCompact: TurnEntry[];
    if (idleCutIndex > 0) {
      toCompact = turns.slice(0, idleCutIndex);
    } else if (summaryTokens + totalTurnTokens >= triggerTokens) {
      const keep = selectRecentWithinBudget(turns, this.keepRecentTokens);
      const keepCount = Math.max(2, keep.length);
      if (turns.length <= keepCount) return;
      toCompact = turns.slice(0, turns.length - keepCount);
    } else {
      return;
    }

    if (toCompact.length === 0) return;

    const transcript = toCompact
      .map((turn) => `[${formatTimeLabel(turn.ts)}] ${turn.role === 'user' ? '用户' : 'Kero'}：${turn.content}`)
      .join('\n');

    const promptParts: string[] = [];
    if (summary) {
      promptParts.push(`旧摘要：\n${summary.text}`);
    }
    promptParts.push(`新增对话：\n${transcript}`);

    const result = await this.model.chat(
      [
        { role: 'system', content: COMPACT_SYSTEM_PROMPT },
        { role: 'user', content: promptParts.join('\n\n') },
      ],
      { temperature: 0.2 },
    );

    const nextText = result.content.trim();
    if (!nextText) return;

    const throughTs = toCompact[toCompact.length - 1]!.ts;
    await this.bus.emit({
      type: MEMORY_SUMMARIZED,
      source: 'kero-context',
      ts: now,
      data: {
        threadId,
        text: nextText,
        throughTs,
        count: (summary?.count ?? 0) + toCompact.length,
      },
    });
  }

  private async loadLatestSummary(threadId: string): Promise<SummaryState | null> {
    const events = await this.bus.query({
      type: MEMORY_SUMMARIZED,
      order: 'desc',
      limit: 20,
    });
    return readSummaryState(events, threadId);
  }

  private async loadUnsummarizedTurns(
    threadId: string,
    excludeEventId: string | undefined,
    afterTs: number | null,
  ): Promise<TurnEntry[]> {
    const since = afterTs !== null ? afterTs + 1 : undefined;
    const baseQuery = {
      ...(since !== undefined ? { since } : {}),
      order: 'desc' as const,
      limit: this.fetchLimit,
    };

    const [users, agents, pulses] = await Promise.all([
      this.bus.query({ ...baseQuery, type: USER_SAID }),
      this.bus.query({ ...baseQuery, type: AGENT_REPLIED }),
      this.bus.query({ ...baseQuery, type: PULSE_RAN }),
    ]);

    const merged = [...users, ...agents, ...pulses]
      .filter((event) => event.id !== excludeEventId && readEventThreadId(event) === threadId)
      .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));

    const turns: TurnEntry[] = [];
    for (const event of merged) {
      const turn = toTurnEntry(event);
      if (turn) turns.push(turn);
    }
    return turns;
  }

  private async loadProfileBlocks(): Promise<string[]> {
    if (this.profileFiles.length === 0) return [];
    const blocks: string[] = [];
    for (const filePath of this.profileFiles) {
      try {
        const text = (await readFile(filePath, 'utf8')).trim();
        if (text) blocks.push(text);
      } catch (err: unknown) {
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          (err as { code?: unknown }).code === 'ENOENT'
        ) {
          continue;
        }
        throw err;
      }
    }
    return blocks;
  }
}
