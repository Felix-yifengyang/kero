import { type FormEvent, useMemo, useState } from 'react';
import type { InfoApi, InfoBriefingEntry, InfoBriefingItem, InfoInteractionAction } from './api.ts';

interface Props {
  readonly infoApi: InfoApi;
  readonly briefings: readonly InfoBriefingItem[];
  readonly onBriefingAdded: (item: InfoBriefingItem) => void;
  readonly onAsk: (prompt: string) => void;
  readonly onError: (err: unknown) => void;
}

const BTN = 'rounded-md border border-zinc-300 px-2.5 py-1 text-xs text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900';
const safeUrl = (raw?: string) => {
  if (!raw) return undefined;
  try { const u = new URL(raw); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined; } catch { return undefined; }
};
const fmtDate = (ts: number) => { const d = new Date(ts); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };
const fmtDateTime = (ts: number) => { const d = new Date(ts); return `${fmtDate(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** 情报速报视图：复用外层 KeroApi/SSE，追问可直接切回对话流。 */
export function InfoView({ infoApi, briefings, onBriefingAdded, onAsk, onError }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [askId, setAskId] = useState<string | null>(null);
  const [askText, setAskText] = useState('');

  const selected = useMemo(() => briefings.find((b) => b.id === selectedId) ?? briefings[0] ?? null, [briefings, selectedId]);

  const interact = (entry: InfoBriefingEntry, action: InfoInteractionAction, note?: string) => {
    const url = safeUrl(entry.urls[0]);
    void infoApi.sendInteraction({ action, title: entry.title, storyKey: entry.storyKey, tags: entry.tags, ...(url ? { url } : {}), ...(note ? { note } : {}) }).catch(onError);
  };

  const handleRun = async () => {
    setRunning(true); setNotice(null);
    try {
      const res = await infoApi.run();
      if (res.briefing) { onBriefingAdded(res.briefing); setSelectedId(res.briefing.id); }
      setNotice(`拉取 ${res.ingest.fetched} 条${res.briefing ? ` · 生成 ${res.briefing.entries.length} 条速报` : ' · 暂无新热点'}`);
    } catch (e) { onError(e); } finally { setRunning(false); }
  };

  const submitAsk = (e: FormEvent, entry: InfoBriefingEntry) => {
    e.preventDefault();
    const q = askText.trim();
    if (!q) return;
    interact(entry, 'asked', q);
    setAskText(''); setAskId(null);
    onAsk(`关于情报《${entry.title}》（${entry.summary}）：${q}`);
  };

  const renderCard = (entry: InfoBriefingEntry, idx: number) => {
    const link = safeUrl(entry.urls[0]);
    const saved = savedIds.has(entry.storyId);
    if (dismissedIds.has(entry.storyId)) {
      return (
        <div key={entry.storyId} className="flex items-center justify-between rounded-lg border border-dashed border-zinc-200 px-3 py-2 text-xs text-zinc-400 dark:border-zinc-800">
          <span className="truncate">已忽略：{entry.title}</span>
          <button type="button" onClick={() => setDismissedIds((p) => { const n = new Set(p); n.delete(entry.storyId); return n; })} className="underline">撤销</button>
        </div>
      );
    }
    return (
      <article key={entry.storyId} className="space-y-2 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="font-mono text-xs text-zinc-400">{String(idx + 1).padStart(2, '0')}</span>
            {link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" onClick={() => interact(entry, 'opened')} className="text-sm font-medium hover:underline">{entry.title}</a>
            ) : <h3 className="text-sm font-medium">{entry.title}</h3>}
          </div>
          {entry.avgScore > 0 && (
            <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{entry.avgScore.toFixed(1)} 分</span>
          )}
        </div>
        {entry.summary && <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">{entry.summary}</p>}
        {entry.reason && <div className="border-l-2 border-zinc-300 pl-2.5 text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">关注点：{entry.reason}</div>}
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
          <span>{fmtDate(entry.publishedAt)}</span>
          <span>·</span>
          <span>{entry.sources.join(' · ')}</span>
          {entry.tags.map((t, i) => <span key={`${t}-${i}`} className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t}</span>)}
          {entry.urls.map((u) => { const s = safeUrl(u); return s ? <a key={s} href={s} target="_blank" rel="noopener noreferrer" onClick={() => interact(entry, 'opened')} className="text-zinc-500 hover:underline">原文 ↗</a> : null; })}
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <button type="button" onClick={() => { const next = !saved; setSavedIds((p) => { const n = new Set(p); if (next) n.add(entry.storyId); else n.delete(entry.storyId); return n; }); if (next) interact(entry, 'saved'); }} className={`${BTN} ${saved ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : ''}`}>{saved ? '已收藏' : '收藏'}</button>
          <button type="button" onClick={() => { setDismissedIds((p) => new Set(p).add(entry.storyId)); interact(entry, 'dismissed'); }} className={BTN}>不感兴趣</button>
          <button type="button" onClick={() => { setAskId((c) => (c === entry.storyId ? null : entry.storyId)); setAskText(''); }} className={BTN}>追问</button>
        </div>
        {askId === entry.storyId && (
          <form onSubmit={(e) => submitAsk(e, entry)} className="flex gap-1.5 pt-1">
            <input value={askText} onChange={(e) => setAskText(e.target.value)} placeholder="追问细节（转到对话）…" className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-2.5 py-1 text-xs outline-none dark:border-zinc-700" />
            <button type="submit" className="rounded-md bg-zinc-900 px-3 py-1 text-xs text-white dark:bg-zinc-100 dark:text-zinc-900">发送</button>
          </form>
        )}
      </article>
    );
  };

  const entries = selected?.entries ?? [];
  const hasTopics = entries.some((e) => Boolean(e.topic));
  const groups = useMemo(() => {
    if (!hasTopics) return [];
    const map = new Map<string, InfoBriefingEntry[]>();
    for (const e of entries) { const k = e.topic ?? '其他'; const arr = map.get(k) ?? []; arr.push(e); map.set(k, arr); }
    return [...map.entries()];
  }, [entries, hasTopics]);

  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {briefings.map((b) => (
              <button key={b.id} type="button" onClick={() => setSelectedId(b.id)} className={`rounded-full px-3 py-1 text-xs ${b.id === selected?.id ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'}`}>
                {b.kind === 'breaking' ? '突发 · ' : ''}{fmtDateTime(b.generatedAt)} · {b.entries.length} 条
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {notice && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">{notice}</span>}
            <button type="button" disabled={running} onClick={() => void handleRun()} className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">{running ? '拉取中…' : '立即拉取'}</button>
          </div>
        </div>

        {!selected ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-zinc-300 py-14 text-xs text-zinc-400 dark:border-zinc-800">
            <span>暂无速报</span>
          </div>
        ) : (
          <section className="space-y-4">
            {selected.kind === 'breaking' && <div className="text-xs font-medium text-amber-600 dark:text-amber-400">突发快讯</div>}
            {hasTopics ? groups.map(([name, list]) => (
              <div key={name} className="space-y-2.5">
                <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{name}</h2>
                {list.map(renderCard)}
              </div>
            )) : entries.map(renderCard)}
          </section>
        )}
      </div>
    </main>
  );
}
