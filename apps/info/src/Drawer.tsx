import { type FormEvent, useEffect, useState } from 'react';
import type { InfoProfileData, InfoProfileSaveInput, InfoSourceConfig, InfoSourceKind, InfoTagItem } from '@kero/client';

export type DrawerTab = 'profile' | 'sources';

interface Props {
  readonly tab: DrawerTab;
  readonly profile: InfoProfileData | null;
  readonly sources: readonly InfoSourceConfig[];
  readonly onClose: () => void;
  readonly onSaveProfile: (input: InfoProfileSaveInput) => Promise<string | null>;
  readonly onSaveSources: (sources: readonly InfoSourceConfig[]) => Promise<string | null>;
}

const INPUT = 'min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950';
const BTN = 'rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-900';

export function Drawer({ tab, profile, sources, onClose, onSaveProfile, onSaveSources }: Props) {
  const [rawMode, setRawMode] = useState(false);
  const [tags, setTags] = useState<readonly InfoTagItem[]>(profile?.tags ?? []);
  const [blocked, setBlocked] = useState<readonly string[]>(profile?.blocked ?? []);
  const [notes, setNotes] = useState(profile?.notes ?? '');
  const [raw, setRaw] = useState(profile?.raw ?? '');
  const [tagIn, setTagIn] = useState('');
  const [blkIn, setBlkIn] = useState('');

  const [srcList, setSrcList] = useState<readonly InfoSourceConfig[]>(sources);
  const [kind, setKind] = useState<InfoSourceKind>('rss');
  const [sName, setSName] = useState('');
  const [sTarget, setSTarget] = useState('');
  const [sFeed, setSFeed] = useState<'top' | 'new' | 'best'>('top');
  const [sPath, setSPath] = useState('');

  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);

  useEffect(() => {
    if (!dirty) {
      setTags(profile?.tags ?? []); setBlocked(profile?.blocked ?? []); setNotes(profile?.notes ?? ''); setRaw(profile?.raw ?? '');
      setSrcList(sources);
    }
  }, [profile, sources, dirty]);

  useEffect(() => {
    setRawMode(false); setDirty(false); setErr(null); setOk(false);
  }, [tab]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const touch = () => { setDirty(true); setOk(false); setErr(null); };

  const addTag = (e: FormEvent) => {
    e.preventDefault();
    const name = tagIn.trim();
    if (!name || tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) return;
    touch(); setTags((p) => [...p, { name, enabled: true }]); setTagIn('');
  };

  const addBlocked = (e: FormEvent) => {
    e.preventDefault();
    const kw = blkIn.trim();
    if (!kw || blocked.some((b) => b.toLowerCase() === kw.toLowerCase())) return;
    touch(); setBlocked((p) => [...p, kw]); setBlkIn('');
  };

  const addSource = (e: FormEvent) => {
    e.preventDefault();
    const name = sName.trim() || (kind === 'hn' ? `HN ${sFeed}` : sTarget.trim());
    const id = `${kind}-${Date.now().toString(36)}`;
    if (kind === 'hn') setSrcList((p) => [...p, { kind: 'hn', id, name, feed: sFeed, limit: 20, enabled: true }]);
    else if (kind === 'github-releases') { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind, id, name, repo: sTarget.trim(), limit: 10, enabled: true }]); }
    else if (kind === 'rss') { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind, id, name, url: sTarget.trim(), limit: 20, enabled: true }]); }
    else { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind: 'json', id, name, url: sTarget.trim(), ...(sPath.trim() ? { itemsPath: sPath.trim() } : {}), limit: 20, enabled: true }]); }
    touch(); setSName(''); setSTarget(''); setSPath('');
  };

  const save = async () => {
    setBusy(true); setErr(null);
    const e = tab === 'profile' ? await onSaveProfile(rawMode ? { raw } : { tags, blocked, notes }) : await onSaveSources(srcList);
    setBusy(false);
    if (e) setErr(e); else { setDirty(false); setOk(true); }
  };

  return (
    <section className="max-h-[55vh] shrink-0 overflow-y-auto border-b border-zinc-200 bg-zinc-100/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mx-auto flex max-w-3xl flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium">
            <span>{tab === 'profile' ? '偏好 · INFO.md' : `信源 (${srcList.length})`}</span>
            {tab === 'profile' && (
              <button type="button" onClick={() => setRawMode((v) => !v)} className={BTN}>{rawMode ? '切回标签' : '编辑 Markdown'}</button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {ok && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
            {err && <span className="max-w-72 truncate text-[11px] text-rose-600 dark:text-rose-400">{err}</span>}
            <button type="button" disabled={busy || !dirty} onClick={() => void save()} className="rounded-md bg-zinc-900 px-3 py-1 text-xs text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? '保存中...' : '保存'}
            </button>
            <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800">关闭</button>
          </div>
        </div>

        {tab === 'profile' && !rawMode && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">关注标签</div>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((t) => (
                  <span key={t.name} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${t.enabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-zinc-200 text-zinc-500 dark:border-zinc-800'}`}>
                    <button type="button" onClick={() => { touch(); setTags((p) => p.map((x) => (x.name === t.name ? { ...x, enabled: !x.enabled } : x))); }}>{t.enabled ? '✓ ' : ''}{t.name}</button>
                    <button type="button" onClick={() => { touch(); setTags((p) => p.filter((x) => x.name !== t.name)); }} className="opacity-50 hover:opacity-100">×</button>
                  </span>
                ))}
              </div>
              <form onSubmit={addTag} className="flex gap-1.5"><input value={tagIn} onChange={(e) => setTagIn(e.target.value)} placeholder="添加标签" className={INPUT} /><button type="submit" className={BTN}>添加</button></form>
            </div>
            <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">屏蔽词 & 补充说明</div>
              <div className="flex flex-wrap gap-1.5">
                {blocked.map((b) => (
                  <span key={b} className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-xs text-rose-700 dark:text-rose-300">
                    {b}<button type="button" onClick={() => { touch(); setBlocked((p) => p.filter((x) => x !== b)); }} className="opacity-60 hover:opacity-100">×</button>
                  </span>
                ))}
              </div>
              <form onSubmit={addBlocked} className="flex gap-1.5"><input value={blkIn} onChange={(e) => setBlkIn(e.target.value)} placeholder="添加屏蔽词" className={INPUT} /><button type="submit" className={BTN}>添加</button></form>
              <textarea value={notes} onChange={(e) => { touch(); setNotes(e.target.value); }} rows={2} placeholder="补充说明（可选）" className={`${INPUT} w-full resize-none`} />
            </div>
          </div>
        )}

        {tab === 'profile' && rawMode && (
          <textarea value={raw} onChange={(e) => { touch(); setRaw(e.target.value); }} rows={9} spellCheck={false} className="w-full rounded-md border border-zinc-300 bg-white p-2.5 font-mono text-xs outline-none dark:border-zinc-700 dark:bg-zinc-950" />
        )}

        {tab === 'sources' && (
          <div className="space-y-2">
            <div className="flex flex-col gap-1">
              {srcList.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <label className="flex min-w-0 flex-1 items-center gap-2">
                    <input type="checkbox" checked={s.enabled !== false} onChange={() => { touch(); setSrcList((p) => p.map((x) => (x.id === s.id ? { ...x, enabled: x.enabled === false } : x))); }} />
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-zinc-800">{s.kind}</span>
                    <span className="truncate font-medium">{s.name}</span>
                    <span className="truncate text-zinc-400">{s.kind === 'hn' ? s.feed ?? 'top' : s.kind === 'github-releases' ? s.repo : s.url}</span>
                  </label>
                  <button type="button" onClick={() => { touch(); setSrcList((p) => p.filter((x) => x.id !== s.id)); }} className="text-zinc-400 hover:text-rose-500">删除</button>
                </div>
              ))}
            </div>
            <form onSubmit={addSource} className="flex flex-wrap gap-1.5">
              <select value={kind} onChange={(e) => setKind(e.target.value as InfoSourceKind)} className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950">
                <option value="rss">RSS</option><option value="hn">HN</option><option value="github-releases">GitHub</option><option value="json">JSON</option>
              </select>
              <input value={sName} onChange={(e) => setSName(e.target.value)} placeholder="名称" className={`${INPUT} max-w-36`} />
              {kind === 'hn' ? (
                <select value={sFeed} onChange={(e) => setSFeed(e.target.value as 'top' | 'new' | 'best')} className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950">
                  <option value="top">top</option><option value="new">new</option><option value="best">best</option>
                </select>
              ) : (
                <input value={sTarget} onChange={(e) => setSTarget(e.target.value)} placeholder={kind === 'github-releases' ? 'owner/repo' : 'https://...'} className={INPUT} />
              )}
              {kind === 'json' && <input value={sPath} onChange={(e) => setSPath(e.target.value)} placeholder="itemsPath" className={`${INPUT} max-w-32`} />}
              <button type="submit" className={BTN}>新增</button>
            </form>
          </div>
        )}
      </div>
    </section>
  );
}
