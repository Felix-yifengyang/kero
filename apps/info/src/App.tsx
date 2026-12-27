import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError, KeroApi, type InfoBriefingEntry, type InfoBriefingItem,
  type InfoInteractionAction, type InfoProfileData, type InfoProfileSaveInput, type InfoSourceConfig,
} from '@kero/client';
import { Drawer, type DrawerTab } from './Drawer.tsx';

const SERVER_URL = (import.meta.env.VITE_KERO_SERVER_URL?.trim() || 'http://127.0.0.1:3210').replace(/\/$/, '');
const TOKEN_KEY = 'kero_token';
const BTN = 'rounded-md border border-zinc-300 px-2.5 py-1 text-xs text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900';

const safeUrl = (raw?: string) => {
  if (!raw) return undefined;
  try { const u = new URL(raw); return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined; } catch { return undefined; }
};
const fmtDate = (ts: number) => { const d = new Date(ts); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`; };
const sortDesc = (xs: readonly InfoBriefingItem[]) => [...new Map(xs.map((b) => [b.id, b])).values()].sort((a, b) => b.generatedAt - a.generatedAt);

export function App() {
  const [token, setToken] = useState(() => { try { return localStorage.getItem(TOKEN_KEY) ?? ''; } catch { return ''; } });
  const [tokenDraft, setTokenDraft] = useState(token);
  const [showToken, setShowToken] = useState(false);
  const [drawer, setDrawer] = useState<DrawerTab | null>(null);
  const api = useMemo(() => new KeroApi({ serverUrl: SERVER_URL, token }), [token]);

  const [status, setStatus] = useState<'connecting' | 'online' | 'offline' | 'auth'>('connecting');
  const [briefings, setBriefings] = useState<readonly InfoBriefingItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sources, setSources] = useState<readonly InfoSourceConfig[]>([]);
  const [profile, setProfile] = useState<InfoProfileData | null>(null);
  const [pulseOn, setPulseOn] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [askId, setAskId] = useState<string | null>(null);
  const [askText, setAskText] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const sessionRef = useRef(0);

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) { setStatus('auth'); setShowToken(true); setError('需要有效 Token'); return; }
    setError(err instanceof Error ? err.message : String(err));
  }, []);

  useEffect(() => {
    const sid = ++sessionRef.current;
    let active = true;
    let timer: number | undefined;
    let attempt = 0;
    const ctrl = new AbortController();
    setStatus('connecting'); setError(null);

    void Promise.allSettled([api.fetchInfoBriefings(20), api.fetchInfoSources(), api.fetchInfoProfile(), api.getInfoPulse()]).then(([b, s, p, pu]) => {
      if (!active || sessionRef.current !== sid) return;
      if (b.status === 'fulfilled') { const sorted = sortDesc(b.value); setBriefings(sorted); setSelectedId(sorted[0]?.id ?? null); } else fail(b.reason);
      if (s.status === 'fulfilled') setSources(s.value); else fail(s.reason);
      if (p.status === 'fulfilled') setProfile(p.value); else fail(p.reason);
      if (pu.status === 'fulfilled') setPulseOn(pu.value); else fail(pu.reason);
    });

    const connect = async () => {
      while (active) {
        try {
          await api.consumeStream(ctrl.signal, {
            onOpen: () => { if (!active) return; attempt = 0; setStatus('online'); },
            onMessage: () => {},
            onBriefing: (item) => {
              if (!active) return;
              setBriefings((prev) => { const next = sortDesc([item, ...prev]); setSelectedId((cur) => (!cur || cur === prev[0]?.id ? next[0]?.id ?? null : cur)); return next; });
              setNotice(item.kind === 'breaking' ? '收到突发快讯' : '收到新速报');
            },
          });
        } catch (err) {
          if (!active || ctrl.signal.aborted) break;
          if (err instanceof ApiError && err.status === 401) { fail(err); break; }
          setStatus('offline');
        }
        if (!active) break;
        await new Promise<void>((r) => { timer = window.setTimeout(r, Math.min(15_000, 1_000 * 2 ** Math.min(attempt++, 4))); });
      }
    };
    void connect();
    return () => { active = false; ctrl.abort(); if (timer !== undefined) clearTimeout(timer); };
  }, [api, fail]);

  const selected = useMemo(() => briefings.find((b) => b.id === selectedId) ?? briefings[0] ?? null, [briefings, selectedId]);

  const interact = (entry: InfoBriefingEntry, action: InfoInteractionAction, note?: string) => {
    const url = safeUrl(entry.urls[0]);
    void api.sendInfoInteraction({ action, title: entry.title, storyKey: entry.storyKey, tags: entry.tags, ...(url ? { url } : {}), ...(note ? { note } : {}) }).catch(fail);
  };

  const handleRun = async () => {
    const sid = sessionRef.current;
    setRunning(true); setError(null); setNotice(null);
    try {
      const res = await api.runInfo();
      if (sessionRef.current !== sid) return;
      if (res.briefing) { setBriefings((p) => sortDesc([res.briefing!, ...p])); setSelectedId(res.briefing.id); }
      setNotice(`拉取 ${res.ingest.fetched} 条${res.briefing ? ` · 生成 ${res.briefing.entries.length} 条速报` : ' · 暂无新热点'}`);
    } catch (e) { if (sessionRef.current === sid) fail(e); } finally { if (sessionRef.current === sid) setRunning(false); }
  };

  const handleSaveProfile = async (input: InfoProfileSaveInput): Promise<string | null> => {
    const sid = sessionRef.current;
    try { const next = await api.saveInfoProfile(input); if (sessionRef.current === sid) setProfile(next); return null; }
    catch (e) { return e instanceof Error ? e.message : String(e); }
  };

  const handleSaveSources = async (next: readonly InfoSourceConfig[]): Promise<string | null> => {
    const sid = sessionRef.current;
    try { const saved = await api.saveInfoSources(next); if (sessionRef.current === sid) setSources(saved); return null; }
    catch (e) { return e instanceof Error ? e.message : String(e); }
  };

  const submitAsk = async (e: FormEvent, entry: InfoBriefingEntry) => {
    e.preventDefault();
    const q = askText.trim();
    if (!q || askBusy) return;
    setAskBusy(true); interact(entry, 'asked', q);
    try {
      const reply = await api.sendChat(`关于情报《${entry.title}》（${entry.summary}）：${q}`, 'info');
      setAnswers((p) => ({ ...p, [entry.storyId]: reply })); setAskText('');
    } catch (err) { fail(err); } finally { setAskBusy(false); }
  };

  const renderCard = (entry: InfoBriefingEntry, idx: number) => {
    const link = safeUrl(entry.urls[0]);
    const saved = savedIds.has(entry.storyId);
    const dismissed = dismissedIds.has(entry.storyId);
    if (dismissed) {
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
          <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{entry.avgScore.toFixed(1)} 分</span>
        </div>
        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">{entry.summary}</p>
        <div className="border-l-2 border-zinc-300 pl-2.5 text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">关注点：{entry.reason}</div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
          <span>{entry.sources.join(' · ')}</span>
          {entry.tags.map((t, i) => <span key={`${t}-${i}`} className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t}</span>)}
          {entry.urls.map((u) => { const s = safeUrl(u); return s ? <a key={s} href={s} target="_blank" rel="noopener noreferrer" onClick={() => interact(entry, 'opened')} className="text-zinc-500 hover:underline">原文 ↗</a> : null; })}
        </div>
        <div className="flex items-center gap-1.5 pt-1">
          <button type="button" onClick={() => { setSavedIds((p) => { const n = new Set(p); if (n.has(entry.storyId)) n.delete(entry.storyId); else { n.add(entry.storyId); interact(entry, 'saved'); } return n; }); }} className={`${BTN} ${saved ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : ''}`}>{saved ? '已收藏' : '收藏'}</button>
          <button type="button" onClick={() => { setDismissedIds((p) => new Set(p).add(entry.storyId)); interact(entry, 'dismissed'); }} className={BTN}>不感兴趣</button>
          <button type="button" onClick={() => { setAskId((c) => (c === entry.storyId ? null : entry.storyId)); setAskText(''); }} className={BTN}>追问</button>
        </div>
        {askId === entry.storyId && (
          <form onSubmit={(e) => void submitAsk(e, entry)} className="flex gap-1.5 pt-1">
            <input value={askText} onChange={(e) => setAskText(e.target.value)} placeholder="追问细节..." className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-2.5 py-1 text-xs outline-none dark:border-zinc-700" />
            <button type="submit" disabled={askBusy} className="rounded-md bg-zinc-900 px-3 py-1 text-xs text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">{askBusy ? '思考中' : '发送'}</button>
          </form>
        )}
        {answers[entry.storyId] && <div className="whitespace-pre-wrap rounded-lg bg-zinc-50 p-2.5 text-xs leading-relaxed text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">{answers[entry.storyId]}</div>}
      </article>
    );
  };

  const enabledTags = profile?.tags.filter((t) => t.enabled).length ?? 0;
  const interest = selected?.entries.filter((e) => e.track === 'interest') ?? [];
  const globalEntries = selected?.entries.filter((e) => e.track !== 'interest') ?? [];

  return (
    <div className="flex h-full flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <div className="flex items-center gap-2 text-sm font-medium">
          <span className={`h-2 w-2 rounded-full ${status === 'online' ? 'bg-emerald-500' : status === 'connecting' ? 'bg-amber-400' : 'bg-rose-500'}`} />
          <span>Kero Info</span>
          <span className="text-xs font-normal text-zinc-400">{status === 'online' ? '已连接' : status === 'connecting' ? '连接中' : status === 'auth' ? '需鉴权' : '离线'}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" disabled={running} onClick={() => void handleRun()} className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">{running ? '拉取中...' : '立即拉取'}</button>
          <button type="button" onClick={() => void api.setInfoPulse(!pulseOn).then(setPulseOn).catch(fail)} className={`${BTN} ${pulseOn ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : ''}`}>突发 Pulse {pulseOn ? '开' : '关'}</button>
          <button type="button" onClick={() => setDrawer((d) => (d === 'profile' ? null : 'profile'))} className={BTN}>偏好{enabledTags ? ` ${enabledTags}` : ''}</button>
          <button type="button" onClick={() => setDrawer((d) => (d === 'sources' ? null : 'sources'))} className={BTN}>信源{sources.length ? ` ${sources.length}` : ''}</button>
          <button type="button" onClick={() => setShowToken((v) => !v)} className={BTN}>Token</button>
        </div>
      </header>

      {showToken && (
        <form onSubmit={(e) => { e.preventDefault(); const v = tokenDraft.trim(); setToken(v); setShowToken(false); try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch {} }} className="flex items-center gap-2 border-b border-zinc-200 bg-zinc-100/70 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900">
          <input type="password" value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder="Bearer Token" className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none dark:border-zinc-700 dark:bg-zinc-950" />
          <button type="submit" className={BTN}>保存</button>
        </form>
      )}

      {drawer && <Drawer tab={drawer} profile={profile} sources={sources} onClose={() => setDrawer(null)} onSaveProfile={handleSaveProfile} onSaveSources={handleSaveSources} />}
      {(error || notice) && (
        <div className={`flex items-center justify-between border-b px-4 py-1.5 text-xs ${error ? 'border-rose-500/20 bg-rose-500/10 text-rose-700 dark:text-rose-300' : 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'}`}>
          <span>{error ?? notice}</span>
          <button type="button" onClick={() => { setError(null); setNotice(null); }} className="opacity-60 hover:opacity-100">关闭</button>
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto max-w-3xl space-y-5">
          {!selected ? (
            <div className="rounded-xl border border-dashed border-zinc-300 py-14 text-center text-xs text-zinc-400 dark:border-zinc-800">
              {status === 'offline' ? '未连接到服务端' : '暂无速报'}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {briefings.map((b) => (
                    <button key={b.id} type="button" onClick={() => setSelectedId(b.id)} className={`rounded-full px-3 py-1 text-xs ${b.id === selected.id ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'border border-zinc-200 text-zinc-600 dark:border-zinc-800 dark:text-zinc-400'}`}>
                      {b.kind === 'breaking' ? '突发 · ' : ''}{fmtDate(b.generatedAt)} · {b.entries.length} 条
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-zinc-400">入池 {selected.stats.inputCount} / 聚簇 {selected.stats.clusterCount} / 入选 {selected.stats.publishedCount}</span>
              </div>

              {selected.kind === 'breaking' ? (
                <section className="space-y-3">
                  <div className="text-xs font-medium text-amber-600 dark:text-amber-400">突发快讯</div>
                  {selected.entries.map(renderCard)}
                </section>
              ) : (
                <>
                  <section className="space-y-3">
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span>我关心的 ({interest.length})</span>
                      {interest.length === 0 && <button type="button" onClick={() => setDrawer('profile')} className="font-normal text-zinc-400 underline">配置标签</button>}
                    </div>
                    {interest.length > 0 ? interest.map(renderCard) : <div className="rounded-lg border border-dashed border-zinc-200 px-3 py-4 text-center text-xs text-zinc-400 dark:border-zinc-800">暂无命中关注标签的条目</div>}
                  </section>
                  {globalEntries.length > 0 && (
                    <section className="space-y-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-zinc-500"><span>破茧热点 ({globalEntries.length})</span><span className="font-normal text-zinc-400">跨领域大事件</span></div>
                      {globalEntries.map(renderCard)}
                    </section>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
