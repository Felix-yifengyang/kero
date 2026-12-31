import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InfoApi, InfoBriefingEntry, InfoFacetCount, InfoInteractionAction } from './api.ts';
import { DateTimeline, type TimelineDateItem } from './DateTimeline.tsx';

interface Props {
  readonly infoApi: InfoApi;
  readonly refreshTick: number;
  readonly onAsk: (prompt: string) => void;
  readonly onError: (err: unknown) => void;
}

const PAGE_SIZE = 30;
const ALL_SOURCE = '';

const safeUrl = (raw?: string) => {
  if (!raw) return undefined;
  try { const u = new URL(raw); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined; } catch { return undefined; }
};
const fmtDate = (ts: number) => {
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
};
const fmtDateTime = (ts: number) => {
  const d = new Date(ts);
  return `${fmtDate(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const toDayKey = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const formatDayHeading = (dayKey: string, todayKey: string, yesterdayKey: string) => {
  const short = dayKey.slice(5).replace('-', '/');
  if (dayKey === todayKey) return { full: `今天 · ${short}`, short: '今天' };
  if (dayKey === yesterdayKey) return { full: `昨天 · ${short}`, short: '昨天' };
  return { full: short, short };
};

function HeartIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 20.5s-7.5-4.7-9.4-9.1C1.2 8.2 3.2 4.8 6.8 4.8c2 0 3.7 1.1 5.2 2.9 1.5-1.8 3.2-2.9 5.2-2.9 3.6 0 5.6 3.4 4.2 6.6-1.9 4.4-9.4 9.1-9.4 9.1Z" />
    </svg>
  );
}

/** 情报卡片网格：无批次概念，按分类隔离、按自然日分组、懒加载分页 + 滚动联动垂直时间轴。 */
export function InfoView({ infoApi, refreshTick, onAsk, onError }: Props) {
  const [items, setItems] = useState<readonly InfoBriefingEntry[]>([]);
  const [topics, setTopics] = useState<readonly InfoFacetCount[]>([]);
  const [sources, setSources] = useState<readonly InfoFacetCount[]>([]);
  const [activeTopic, setActiveTopic] = useState('');
  const [serverTopic, setServerTopic] = useState('');
  const [sourceFilter, setSourceFilter] = useState(ALL_SOURCE);
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [undoItem, setUndoItem] = useState<InfoBriefingEntry | null>(null);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(() => new Set());
  const [activeEntry, setActiveEntry] = useState<InfoBriefingEntry | null>(null);
  const [askText, setAskText] = useState('');
  const [activeDayKey, setActiveDayKey] = useState('');

  const mainRef = useRef<HTMLElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const reqIdRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(queryInput.trim()), 250);
    return () => clearTimeout(t);
  }, [queryInput]);

  useEffect(() => {
    if (!activeEntry) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setActiveEntry(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeEntry]);

  useEffect(() => {
    if (!undoItem) return;
    const t = setTimeout(() => setUndoItem(null), 4000);
    return () => clearTimeout(t);
  }, [undoItem]);

  useEffect(() => {
    const id = ++reqIdRef.current;
    loadingMoreRef.current = false;
    setLoading(true);
    infoApi.fetchItems({
      limit: PAGE_SIZE,
      ...(activeTopic ? { topic: activeTopic } : {}),
      ...(sourceFilter ? { source: sourceFilter } : {}),
      ...(query ? { q: query } : {}),
    }).then((page) => {
      if (id !== reqIdRef.current) return;
      setItems(page.items);
      setTopics(page.topics);
      setSources(page.sources);
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
      setServerTopic(page.activeTopic);
    }).catch((err) => {
      if (id === reqIdRef.current) onError(err);
    }).finally(() => {
      if (id === reqIdRef.current) setLoading(false);
    });
  }, [infoApi, activeTopic, sourceFilter, query, refreshTick, onError]);

  const loadMore = useCallback(async () => {
    if (!hasMore || !cursor || loadingMoreRef.current || loading) return;
    const id = reqIdRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await infoApi.fetchItems({
        limit: PAGE_SIZE,
        cursor,
        ...(activeTopic ? { topic: activeTopic } : {}),
        ...(sourceFilter ? { source: sourceFilter } : {}),
        ...(query ? { q: query } : {}),
      });
      if (id !== reqIdRef.current) return;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.storyId));
        return [...prev, ...page.items.filter((x) => !seen.has(x.storyId))];
      });
      setHasMore(page.hasMore);
      setCursor(page.nextCursor);
    } catch (err) {
      if (id === reqIdRef.current) onError(err);
    } finally {
      if (id === reqIdRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [infoApi, hasMore, cursor, loading, activeTopic, sourceFilter, query, onError]);

  useEffect(() => {
    const target = sentinelRef.current;
    const root = mainRef.current;
    if (!target || !root || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries[0]?.isIntersecting) void loadMore(); },
      { root, rootMargin: '240px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loadMore, items.length]);

  const visibleItems = useMemo(
    () => items.filter((e) => !dismissedIds.has(e.storyId)),
    [items, dismissedIds],
  );

  const dayGroups = useMemo(() => {
    const now = Date.now();
    const todayKey = toDayKey(now);
    const yesterdayKey = toDayKey(now - 86_400_000);
    const map = new Map<string, InfoBriefingEntry[]>();
    for (const e of visibleItems) {
      const key = toDayKey(e.publishedAt);
      const arr = map.get(key) ?? [];
      arr.push(e);
      map.set(key, arr);
    }
    return [...map.entries()].map(([key, list]) => {
      const label = formatDayHeading(key, todayKey, yesterdayKey);
      return { key, fullLabel: label.full, shortLabel: label.short, items: list };
    });
  }, [visibleItems]);

  const timelineDates: TimelineDateItem[] = useMemo(
    () => dayGroups.map((g) => ({ key: g.key, label: g.shortLabel, count: g.items.length })),
    [dayGroups],
  );

  const syncActiveDay = useCallback(() => {
    const root = mainRef.current;
    if (!root || dayGroups.length === 0) return;
    const rootRect = root.getBoundingClientRect();
    const threshold = rootRect.top + 130;
    const atBottom = root.scrollHeight - root.scrollTop - root.clientHeight < 24;
    if (atBottom) {
      setActiveDayKey(dayGroups[dayGroups.length - 1]!.key);
      return;
    }
    let current = dayGroups[0]!.key;
    for (const g of dayGroups) {
      const el = sectionRefs.current.get(g.key);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= threshold) current = g.key;
      else break;
    }
    setActiveDayKey(current);
  }, [dayGroups]);

  useEffect(() => {
    syncActiveDay();
  }, [syncActiveDay]);

  const onScroll = () => {
    if (rafRef.current !== null) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      syncActiveDay();
    });
  };

  useEffect(() => () => {
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
  }, []);

  const jumpToDay = (key: string) => {
    const el = sectionRefs.current.get(key);
    if (!el) return;
    setActiveDayKey(key);
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const interact = useCallback((entry: InfoBriefingEntry, action: InfoInteractionAction, note?: string) => {
    const url = safeUrl(entry.urls[0]);
    void infoApi.sendInteraction({ action, title: entry.title, storyKey: entry.storyKey, tags: entry.tags, ...(url ? { url } : {}), ...(note ? { note } : {}) }).catch(onError);
  }, [infoApi, onError]);

  const toggleSave = (entry: InfoBriefingEntry) => {
    const next = !savedIds.has(entry.storyId);
    setSavedIds((p) => { const n = new Set(p); if (next) n.add(entry.storyId); else n.delete(entry.storyId); return n; });
    if (next) interact(entry, 'saved');
  };

  const dismissEntry = (entry: InfoBriefingEntry) => {
    setDismissedIds((p) => new Set(p).add(entry.storyId));
    setUndoItem(entry);
    if (activeEntry?.storyId === entry.storyId) setActiveEntry(null);
    interact(entry, 'dismissed');
  };

  const markBroken = (url: string) => {
    setBrokenImages((p) => (p.has(url) ? p : new Set(p).add(url)));
  };

  const submitAsk = (e: FormEvent, entry: InfoBriefingEntry) => {
    e.preventDefault();
    const q = askText.trim();
    if (!q) return;
    interact(entry, 'asked', q);
    setAskText('');
    setActiveEntry(null);
    onAsk(`关于情报《${entry.title}》（${entry.summary}）：${q}`);
  };

  const activeImg = activeEntry ? safeUrl(activeEntry.imageUrl) : undefined;
  const activeLink = activeEntry ? safeUrl(activeEntry.urls[0]) : undefined;
  const resolvedActiveDay = timelineDates.some((d) => d.key === activeDayKey) ? activeDayKey : (timelineDates[0]?.key ?? '');

  const displayTopic = activeTopic && topics.some((t) => t.name === activeTopic) ? activeTopic : serverTopic;

  return (
    <main ref={mainRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto">
      {topics.length > 0 && (
        <div className="k-header sticky top-0 z-10 px-4 py-2 sm:px-6">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2">
            <div className="k-scrollbar-none flex min-w-0 items-center gap-1.5 overflow-x-auto">
              {topics.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => {
                    if (t.name === displayTopic) return;
                    setActiveTopic(t.name);
                    setSourceFilter(ALL_SOURCE);
                    mainRef.current?.scrollTo({ top: 0 });
                  }}
                  className={`k-pill shrink-0 ${t.name === displayTopic ? 'k-pill-active' : ''}`}
                >
                  <span>{t.name}</span>
                  <span className="opacity-65">{t.count}</span>
                </button>
              ))}
              <span className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
              <button
                type="button"
                onClick={() => { setSourceFilter(ALL_SOURCE); mainRef.current?.scrollTo({ top: 0 }); }}
                className={`k-chip shrink-0 ${sourceFilter === ALL_SOURCE ? 'k-chip-active' : ''}`}
              >
                全部
              </button>
              {sources.map((s) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => { setSourceFilter(s.name); mainRef.current?.scrollTo({ top: 0 }); }}
                  className={`k-chip shrink-0 ${sourceFilter === s.name ? 'k-chip-active' : ''}`}
                >
                  <span>{s.name}</span>
                  <span className="opacity-60">{s.count}</span>
                </button>
              ))}
            </div>
            <input
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder={`搜索「${displayTopic || '情报'}」…`}
              className="k-input w-44 py-1 text-xs sm:w-56"
            />
          </div>
        </div>
      )}

      <div className={`mx-auto max-w-[1400px] px-4 py-4 sm:px-6 sm:py-5 ${timelineDates.length > 0 ? 'pr-16 sm:pr-24' : ''}`}>
        {loading && visibleItems.length === 0 ? (
          <div className="flex justify-center py-20 text-xs text-ink-muted">加载中…</div>
        ) : visibleItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line-strong py-20 text-xs text-ink-muted">
            <span>{topics.length === 0 ? '暂无情报' : '当前筛选下无内容'}</span>
          </div>
        ) : (
          <div className="space-y-6">
            {dayGroups.map((group) => (
              <section
                key={group.key}
                data-day-key={group.key}
                ref={(el) => {
                  if (el) sectionRefs.current.set(group.key, el);
                  else sectionRefs.current.delete(group.key);
                }}
                className="scroll-mt-16 space-y-3"
              >
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-semibold text-ink">{group.fullLabel}</span>
                  <span className="text-[11px] text-ink-muted">{group.items.length} 条</span>
                  <span className="h-px flex-1 bg-line" />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
                  {group.items.map((entry) => {
                    const img = safeUrl(entry.imageUrl);
                    const showImg = Boolean(img && !brokenImages.has(img));
                    const saved = savedIds.has(entry.storyId);
                    return (
                      <article
                        key={entry.storyId}
                        onClick={() => { setActiveEntry(entry); setAskText(''); }}
                        className="k-card group flex cursor-pointer flex-col overflow-hidden"
                      >
                        <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted-bg">
                          {showImg && img ? (
                            <img
                              src={img}
                              alt=""
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() => markBroken(img)}
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center px-3 text-center text-xs font-medium tracking-wide text-ink-muted">
                              {entry.sources[0] ?? entry.topic ?? 'INFO'}
                            </div>
                          )}
                          {entry.avgScore > 0 && (
                            <span className="absolute right-2 top-2 rounded-pill bg-black/55 px-2 py-0.5 font-mono text-[10px] text-white backdrop-blur-sm">
                              {entry.avgScore.toFixed(1)}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col justify-between gap-2.5 p-3">
                          <h3 className="line-clamp-2 text-[13.5px] font-medium leading-snug text-ink">{entry.title}</h3>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
                            <span className="truncate">{entry.sources.join(' · ')} · {fmtDateTime(entry.publishedAt)}</span>
                            <button
                              type="button"
                              aria-label={saved ? '取消收藏' : '收藏'}
                              onClick={(e) => { e.stopPropagation(); toggleSave(entry); }}
                              className={`shrink-0 rounded-pill p-1 transition hover:bg-muted-bg ${saved ? 'text-accent' : 'text-ink-muted hover:text-ink'}`}
                            >
                              <HeartIcon filled={saved} />
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}

            {hasMore && (
              <div ref={sentinelRef} className="flex justify-center py-4">
                <button type="button" disabled={loadingMore} onClick={() => void loadMore()} className="k-btn">
                  {loadingMore ? '加载中…' : '加载更多'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <DateTimeline dates={timelineDates} activeKey={resolvedActiveDay} onSelect={jumpToDay} />

      {activeEntry && (
        <div
          onClick={() => setActiveEntry(null)}
          className="fixed inset-0 z-30 flex items-center justify-center p-4"
          style={{ background: 'var(--k-backdrop)', backdropFilter: 'blur(4px)' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`k-overlay-panel grid max-h-[88vh] w-full overflow-hidden rounded-modal ${activeImg && !brokenImages.has(activeImg) ? 'max-w-4xl md:grid-cols-[1.15fr_1fr]' : 'max-w-xl'}`}
          >
            {activeImg && !brokenImages.has(activeImg) && (
              <div className="flex max-h-[42vh] items-center justify-center bg-muted-bg md:max-h-[88vh]">
                <img
                  src={activeImg}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => markBroken(activeImg)}
                  className="max-h-full w-full object-contain"
                />
              </div>
            )}
            <div className="flex min-h-0 flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-line px-5 py-3 text-xs text-ink-muted">
                <div className="flex min-w-0 items-center gap-1.5 truncate">
                  {activeEntry.topic && <span className="k-chip k-chip-active py-0.5 text-[11px]">{activeEntry.topic}</span>}
                  <span className="truncate">{activeEntry.sources.join(' · ')}</span>
                  <span>·</span>
                  <span>{fmtDateTime(activeEntry.publishedAt)}</span>
                </div>
                <button type="button" onClick={() => setActiveEntry(null)} className="k-btn border-transparent px-2 py-0.5 text-sm">×</button>
              </div>
              <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                <h2 className="text-base font-semibold leading-snug text-ink">{activeEntry.title}</h2>
                {activeEntry.summary && <p className="text-[13px] leading-relaxed text-ink-secondary">{activeEntry.summary}</p>}
                {activeEntry.reason && <div className="rounded-control bg-muted-bg px-3 py-2 text-xs text-ink-secondary">关注点：{activeEntry.reason}</div>}
                {activeEntry.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeEntry.tags.map((t, i) => <span key={`${t}-${i}`} className="k-chip py-0.5 text-[11px]">#{t}</span>)}
                  </div>
                )}
              </div>
              <div className="space-y-2.5 border-t border-line px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {activeLink && (
                    <a href={activeLink} target="_blank" rel="noopener noreferrer" onClick={() => interact(activeEntry, 'opened')} className="k-btn k-btn-primary">
                      阅读原文 ↗
                    </a>
                  )}
                  <button type="button" onClick={() => toggleSave(activeEntry)} className={`k-btn ${savedIds.has(activeEntry.storyId) ? 'k-btn-saved' : ''}`}>
                    <HeartIcon filled={savedIds.has(activeEntry.storyId)} />
                    <span>{savedIds.has(activeEntry.storyId) ? '已收藏' : '收藏'}</span>
                  </button>
                  <button type="button" onClick={() => dismissEntry(activeEntry)} className="k-btn">不感兴趣</button>
                </div>
                <form onSubmit={(e) => submitAsk(e, activeEntry)} className="flex gap-2">
                  <input value={askText} onChange={(e) => setAskText(e.target.value)} placeholder="追问细节（转到对话）…" className="k-input min-w-0 flex-1" />
                  <button type="submit" disabled={!askText.trim()} className="k-btn">追问</button>
                </form>
              </div>
            </div>
          </div>
        </div>
      )}

      {undoItem && (
        <div className="k-overlay-panel fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-pill px-4 py-2 text-xs text-ink">
          <span className="max-w-56 truncate">已忽略：{undoItem.title}</span>
          <button
            type="button"
            onClick={() => { setDismissedIds((p) => { const n = new Set(p); n.delete(undoItem.storyId); return n; }); setUndoItem(null); }}
            className="font-medium text-accent hover:underline"
          >
            撤销
          </button>
        </div>
      )}
    </main>
  );
}
