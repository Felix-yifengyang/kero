import { type FormEvent, useEffect, useState } from 'react';
import type { ClientSettings } from '@kero/client';
import type { InfoProfileData, InfoProfileSaveInput, InfoSourceConfig, InfoSourceKind, InfoTagItem } from './api.ts';

export type DrawerTab = 'general' | 'feeds';

interface Props {
  readonly tab: DrawerTab;
  readonly onTabChange: (tab: DrawerTab) => void;
  readonly settings: ClientSettings;
  readonly defaultServerUrl: string;
  readonly pulseOn: boolean;
  readonly profile: InfoProfileData | null;
  readonly sources: readonly InfoSourceConfig[];
  readonly onSaveSettings: (next: ClientSettings) => void;
  readonly onTogglePulse: () => void;
  readonly onSaveProfile: (input: InfoProfileSaveInput) => Promise<string | null>;
  readonly onSaveSources: (sources: readonly InfoSourceConfig[]) => Promise<string | null>;
  readonly onClose: () => void;
}

const INPUT = 'min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950';
const BTN = 'rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-900';

/** 统一设置抽屉：通用（服务地址 / Token / 主动提醒）｜订阅（关注偏好与信源）。 */
export function Drawer({ tab, onTabChange, settings, defaultServerUrl, pulseOn, profile, sources, onSaveSettings, onTogglePulse, onSaveProfile, onSaveSources, onClose }: Props) {
  const [urlDraft, setUrlDraft] = useState(settings.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(settings.token);
  const [genDirty, setGenDirty] = useState(false);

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

  const [profDirty, setProfDirty] = useState(false);
  const [srcDirty, setSrcDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);

  useEffect(() => { setUrlDraft(settings.serverUrl); setTokenDraft(settings.token); setGenDirty(false); }, [settings]);
  useEffect(() => {
    if (!profDirty) { setTags(profile?.tags ?? []); setBlocked(profile?.blocked ?? []); setNotes(profile?.notes ?? ''); setRaw(profile?.raw ?? ''); }
    if (!srcDirty) setSrcList(sources);
  }, [profile, sources, profDirty, srcDirty]);
  useEffect(() => { setErr(null); setOk(false); }, [tab]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const touchProf = () => { setProfDirty(true); setOk(false); setErr(null); };
  const touchSrc = () => { setSrcDirty(true); setOk(false); setErr(null); };

  const addTag = (e: FormEvent) => {
    e.preventDefault();
    const name = tagIn.trim();
    if (!name || tags.some((t) => t.name.toLowerCase() === name.toLowerCase())) return;
    touchProf(); setTags((p) => [...p, { name, enabled: true }]); setTagIn('');
  };
  const addBlocked = (e: FormEvent) => {
    e.preventDefault();
    const kw = blkIn.trim();
    if (!kw || blocked.some((b) => b.toLowerCase() === kw.toLowerCase())) return;
    touchProf(); setBlocked((p) => [...p, kw]); setBlkIn('');
  };
  const addSource = (e: FormEvent) => {
    e.preventDefault();
    const name = sName.trim() || (kind === 'hn' ? `HN ${sFeed}` : sTarget.trim());
    const id = `${kind}-${Date.now().toString(36)}`;
    if (kind === 'hn') setSrcList((p) => [...p, { kind: 'hn', id, name, feed: sFeed, limit: 20, enabled: true }]);
    else if (kind === 'github-releases') { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind, id, name, repo: sTarget.trim(), limit: 10, enabled: true }]); }
    else if (kind === 'rss') { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind, id, name, url: sTarget.trim(), limit: 20, enabled: true }]); }
    else { if (!sTarget.trim()) return; setSrcList((p) => [...p, { kind: 'json', id, name, url: sTarget.trim(), ...(sPath.trim() ? { itemsPath: sPath.trim() } : {}), limit: 20, enabled: true }]); }
    touchSrc(); setSName(''); setSTarget(''); setSPath('');
  };

  const dirty = tab === 'general' ? genDirty : profDirty || srcDirty;
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (tab === 'general') {
      onSaveSettings({ serverUrl: urlDraft || defaultServerUrl, token: tokenDraft });
      setGenDirty(false); setOk(true); setErr(null);
      return;
    }
    setBusy(true); setErr(null);
    const msgs: string[] = [];
    if (profDirty) { const m = await onSaveProfile(rawMode ? { raw } : { tags, blocked, notes }); if (m) msgs.push(m); else setProfDirty(false); }
    if (srcDirty) { const m = await onSaveSources(srcList); if (m) msgs.push(m); else setSrcDirty(false); }
    setBusy(false);
    if (msgs.length) setErr(msgs.join('；')); else setOk(true);
  };

  return (
    <section className="max-h-[58vh] shrink-0 overflow-y-auto border-b border-zinc-200 bg-zinc-100/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mx-auto flex max-w-3xl flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium">设置</span>
            <div className="flex gap-1">
              {([['general', '通用'], ['feeds', '订阅']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => onTabChange(id)} className={`rounded-md border px-2 py-0.5 text-xs transition ${tab === id ? 'border-zinc-400 bg-white text-zinc-900 dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100' : 'border-transparent text-zinc-500 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {ok && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
            {err && <span className="max-w-64 truncate text-[11px] text-rose-600 dark:text-rose-400">{err}</span>}
            <button type="button" disabled={busy || !dirty} onClick={() => void save()} className="rounded-md bg-zinc-900 px-3 py-1 text-xs text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? '保存中…' : '保存'}
            </button>
            <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800">关闭</button>
          </div>
        </div>

        {tab === 'general' ? (
          <form onSubmit={(e) => void save(e)} className="flex flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
            <label className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">服务地址</span>
              <input value={urlDraft} onChange={(e) => { setUrlDraft(e.target.value); setGenDirty(true); setOk(false); }} placeholder={defaultServerUrl} className={INPUT} />
            </label>
            <label className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">Token</span>
              <input type="password" value={tokenDraft} onChange={(e) => { setTokenDraft(e.target.value); setGenDirty(true); setOk(false); }} placeholder="KERO_TOKEN" autoComplete="off" className={INPUT} />
            </label>
            <div className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">主动提醒</span>
              <button type="button" onClick={onTogglePulse} className={`rounded-md border px-2.5 py-1 text-xs transition ${pulseOn ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'}`}>
                {pulseOn ? '开' : '关'}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-300">关注偏好</span>
                <button type="button" onClick={() => setRawMode((v) => !v)} className={BTN}>{rawMode ? '切回标签' : 'Markdown'}</button>
              </div>
              {rawMode ? (
                <textarea value={raw} onChange={(e) => { touchProf(); setRaw(e.target.value); }} rows={7} spellCheck={false} className="w-full rounded-md border border-zinc-300 bg-transparent p-2 font-mono text-xs outline-none dark:border-zinc-700" />
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {tags.map((t) => (
                        <span key={t.name} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${t.enabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-zinc-200 text-zinc-500 dark:border-zinc-800'}`}>
                          <button type="button" onClick={() => { touchProf(); setTags((p) => p.map((x) => (x.name === t.name ? { ...x, enabled: !x.enabled } : x))); }}>{t.enabled ? '✓ ' : ''}{t.name}</button>
                          <button type="button" onClick={() => { touchProf(); setTags((p) => p.filter((x) => x.name !== t.name)); }} className="opacity-50 hover:opacity-100">×</button>
                        </span>
                      ))}
                    </div>
                    <form onSubmit={addTag} className="flex gap-1.5"><input value={tagIn} onChange={(e) => setTagIn(e.target.value)} placeholder="添加关注标签" className={INPUT} /><button type="submit" className={BTN}>添加</button></form>
                  </div>
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {blocked.map((b) => (
                        <span key={b} className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-xs text-rose-700 dark:text-rose-300">
                          {b}<button type="button" onClick={() => { touchProf(); setBlocked((p) => p.filter((x) => x !== b)); }} className="opacity-60 hover:opacity-100">×</button>
                        </span>
                      ))}
                    </div>
                    <form onSubmit={addBlocked} className="flex gap-1.5"><input value={blkIn} onChange={(e) => setBlkIn(e.target.value)} placeholder="添加屏蔽词" className={INPUT} /><button type="submit" className={BTN}>添加</button></form>
                    <textarea value={notes} onChange={(e) => { touchProf(); setNotes(e.target.value); }} rows={2} placeholder="补充说明（可选）" className={`${INPUT} w-full resize-none`} />
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">信源 ({srcList.length})</div>
              <div className="flex flex-col gap-1">
                {srcList.map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 px-2.5 py-1 text-xs dark:border-zinc-800">
                    <label className="flex min-w-0 flex-1 items-center gap-2">
                      <input type="checkbox" checked={s.enabled !== false} onChange={() => { touchSrc(); setSrcList((p) => p.map((x) => (x.id === s.id ? { ...x, enabled: x.enabled === false } : x))); }} />
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-zinc-800">{s.kind}</span>
                      <span className="truncate font-medium">{s.name}</span>
                      <span className="truncate text-zinc-400">{s.kind === 'hn' ? s.feed ?? 'top' : s.kind === 'github-releases' ? s.repo : s.url}</span>
                    </label>
                    <button type="button" onClick={() => { touchSrc(); setSrcList((p) => p.filter((x) => x.id !== s.id)); }} className="text-zinc-400 hover:text-rose-500">删除</button>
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
          </div>
        )}
      </div>
    </section>
  );
}
