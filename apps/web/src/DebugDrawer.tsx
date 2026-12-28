import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { ClientSettings, EditableFileName, HealthReport, KeroApi, ProbeResult, TaskItem } from '@kero/client';

export type DebugTab = 'general' | 'debug';

interface Props {
  readonly api: KeroApi;
  readonly tab: DebugTab;
  readonly onTabChange: (tab: DebugTab) => void;
  readonly settings: ClientSettings;
  readonly defaultServerUrl: string;
  readonly pulseEnabled: boolean;
  readonly pulseBusy: boolean;
  readonly onSaveSettings: (next: ClientSettings) => void;
  readonly onTogglePulse: () => void;
  readonly onClose: () => void;
  readonly onError: (err: unknown) => void;
}

const FILES: readonly EditableFileName[] = ['MEMORY.md', 'SOUL.md', 'RULES.md'];
const BTN = 'rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900';
const INPUT = 'min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950';
const BADGE = 'rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400';

function ProbeRow({ label, probe }: { label: string; probe: ProbeResult }) {
  const disabled = probe.enabled === false;
  const dot = disabled ? 'bg-zinc-400' : probe.ok ? 'bg-emerald-500' : 'bg-rose-500';
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-zinc-200 bg-white px-2.5 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex min-w-0 items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="font-medium">{label}</span>
        {probe.name && <span className="truncate text-zinc-400">{probe.name}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {disabled && <span className="text-zinc-400">未启用</span>}
        {probe.ms !== undefined && <span className="font-mono text-[11px] text-zinc-400">{probe.ms}ms</span>}
        {probe.error && <span className="max-w-52 truncate text-rose-600 dark:text-rose-400">{probe.error}</span>}
      </div>
    </div>
  );
}

/** 统一设置抽屉：通用（服务地址 / Token / 主动提醒）｜调试（状态 / 任务 / 文件）。 */
export function DebugDrawer({ api, tab, onTabChange, settings, defaultServerUrl, pulseEnabled, pulseBusy, onSaveSettings, onTogglePulse, onClose, onError }: Props) {
  const [urlDraft, setUrlDraft] = useState(settings.serverUrl);
  const [tokenDraft, setTokenDraft] = useState(settings.token);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);

  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [tasks, setTasks] = useState<readonly TaskItem[]>([]);
  const [fileName, setFileName] = useState<EditableFileName>('MEMORY.md');
  const [content, setContent] = useState('');
  const [fileSaved, setFileSaved] = useState(false);

  useEffect(() => {
    setUrlDraft(settings.serverUrl);
    setTokenDraft(settings.token);
    setDirty(false);
  }, [settings]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (err) { onError(err); } finally { setBusy(false); }
  }, [onError]);

  const loadDebug = useCallback((fresh: boolean) => run(async () => {
    const [h, t, f] = await Promise.all([api.fetchHealth(fresh), api.fetchTasks(), api.fetchFile(fileName)]);
    setHealth(h); setTasks(t); setContent(f); setFileSaved(false);
  }), [api, fileName, run]);

  useEffect(() => {
    if (tab === 'debug') void loadDebug(false);
  }, [tab, loadDebug]);

  const saveGeneral = (e?: FormEvent) => {
    e?.preventDefault();
    onSaveSettings({ serverUrl: urlDraft || defaultServerUrl, token: tokenDraft });
    setDirty(false); setSaved(true);
  };

  return (
    <section className="max-h-[55vh] shrink-0 overflow-y-auto border-b border-zinc-200 bg-zinc-100/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mx-auto flex max-w-2xl flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium">设置</span>
            <div className="flex gap-1">
              {([['general', '通用'], ['debug', '调试']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => onTabChange(id)} className={`rounded-md border px-2 py-0.5 text-xs transition ${tab === id ? 'border-zinc-400 bg-white text-zinc-900 dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100' : 'border-transparent text-zinc-500 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {tab === 'general' && saved && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
            {tab === 'general'
              ? <button type="button" disabled={!dirty} onClick={() => saveGeneral()} className="rounded-md bg-zinc-900 px-3 py-1 text-xs text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">保存</button>
              : <button type="button" disabled={busy} onClick={() => void loadDebug(true)} className={BTN}>{busy ? '刷新中…' : '刷新'}</button>}
            <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800">关闭</button>
          </div>
        </div>

        {tab === 'general' ? (
          <form onSubmit={saveGeneral} className="flex flex-col gap-2 rounded-lg border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950">
            <label className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">服务地址</span>
              <input value={urlDraft} onChange={(e) => { setUrlDraft(e.target.value); setDirty(true); setSaved(false); }} placeholder={defaultServerUrl} className={INPUT} />
            </label>
            <label className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">Token</span>
              <input type="password" value={tokenDraft} onChange={(e) => { setTokenDraft(e.target.value); setDirty(true); setSaved(false); }} placeholder="KERO_TOKEN" autoComplete="off" className={INPUT} />
            </label>
            <div className="flex items-center gap-3 text-xs">
              <span className="w-16 shrink-0 text-zinc-500">主动提醒</span>
              <button type="button" disabled={pulseBusy} onClick={onTogglePulse} className={`rounded-md border px-2.5 py-1 text-xs transition disabled:opacity-50 ${pulseEnabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400'}`}>
                {pulseEnabled ? '开' : '关'}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            {health && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                <ProbeRow label="DB" probe={health.db} />
                <ProbeRow label="LLM" probe={health.llm} />
                <ProbeRow label="Judge" probe={health.judge} />
                <ProbeRow label="Search" probe={health.search} />
              </div>
            )}
            <div className="space-y-1.5 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="text-[11px] font-medium text-zinc-500">任务 ({tasks.length})</div>
              {tasks.length === 0 ? <div className="py-1 text-xs text-zinc-400">暂无任务</div> : tasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{t.title}</span>
                    <span className={BADGE}>{t.status}</span>
                    <span className={BADGE}>{t.scope}</span>
                    {t.error && <span className="truncate text-rose-500">{t.error}</span>}
                  </div>
                  {t.status === 'pending' && (
                    <button type="button" disabled={busy} onClick={() => void run(async () => { await api.cancelTask(t.id); setTasks(await api.fetchTasks()); })} className={BTN}>取消</button>
                  )}
                </div>
              ))}
            </div>
            <div className="space-y-1.5 rounded-lg border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex items-center justify-between gap-2">
                <div className="flex gap-1">
                  {FILES.map((name) => (
                    <button key={name} type="button" onClick={() => { setFileName(name); setFileSaved(false); }} className={`rounded border px-2 py-0.5 text-[11px] ${fileName === name ? 'border-zinc-400 bg-zinc-100 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100' : 'border-transparent text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}>
                      {name}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  {fileSaved && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
                  <button type="button" disabled={busy} onClick={() => void run(async () => { setFileSaved(false); await api.saveFile(fileName, content); setFileSaved(true); })} className="rounded-md bg-zinc-900 px-2.5 py-0.5 text-[11px] text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">保存</button>
                </div>
              </div>
              <textarea value={content} onChange={(e) => { setContent(e.target.value); if (fileSaved) setFileSaved(false); }} disabled={busy} rows={6} spellCheck={false} className="w-full resize-y rounded-md border border-zinc-300 bg-transparent p-2 font-mono text-xs leading-relaxed outline-none focus:border-zinc-500 disabled:opacity-60 dark:border-zinc-700" />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
