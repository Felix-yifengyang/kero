import { useCallback, useEffect, useState } from 'react';
import type { EditableFileName, HealthReport, KeroApi, ProbeResult, TaskItem } from '@kero/client';

export type DebugTab = 'health' | 'tasks' | 'files';

interface Props {
  readonly api: KeroApi;
  readonly tab: DebugTab;
  readonly onClose: () => void;
  readonly onError: (err: unknown) => void;
}

const FILES: readonly EditableFileName[] = ['MEMORY.md', 'SOUL.md', 'RULES.md'];
const BTN = 'rounded-md border border-zinc-300 bg-white px-2.5 py-1 text-xs text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300';
const BADGE = 'rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400';

function ProbeRow({ label, probe }: { label: string; probe: ProbeResult }) {
  const disabled = probe.enabled === false;
  const dot = disabled ? 'bg-zinc-400' : probe.ok ? 'bg-emerald-500' : 'bg-rose-500';
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex min-w-0 items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="font-medium text-zinc-800 dark:text-zinc-200">{label}</span>
        {probe.name && <span className="truncate text-zinc-400">{probe.name}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {disabled && <span className="text-zinc-400">未启用</span>}
        {probe.ms !== undefined && <span className="font-mono text-[11px] text-zinc-400">{probe.ms}ms</span>}
        {probe.error && <span className="max-w-64 truncate text-rose-600 dark:text-rose-400">{probe.error}</span>}
      </div>
    </div>
  );
}

export function DebugDrawer({ api, tab, onClose, onError }: Props) {
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [tasks, setTasks] = useState<readonly TaskItem[]>([]);
  const [fileName, setFileName] = useState<EditableFileName>('MEMORY.md');
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState(false);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (err) { onError(err); } finally { setBusy(false); }
  }, [onError]);

  const loadHealth = useCallback((fresh: boolean) => run(async () => setHealth(await api.fetchHealth(fresh))), [api, run]);
  const loadTasks = useCallback(() => run(async () => setTasks(await api.fetchTasks())), [api, run]);
  const loadFile = useCallback((name: EditableFileName) => run(async () => { setSaved(false); setContent(await api.fetchFile(name)); }), [api, run]);

  useEffect(() => {
    if (tab === 'health') void loadHealth(false);
    else if (tab === 'tasks') void loadTasks();
    else void loadFile(fileName);
  }, [tab, fileName, loadHealth, loadTasks, loadFile]);

  const closeBtn = <button type="button" onClick={onClose} className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800">关闭</button>;

  return (
    <section className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-zinc-200 bg-zinc-100/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {tab === 'files' && FILES.map((name) => (
              <button key={name} type="button" onClick={() => setFileName(name)} className={`rounded-md border px-2 py-1 text-xs transition ${fileName === name ? 'border-zinc-400 bg-white text-zinc-900 dark:border-zinc-600 dark:bg-zinc-950 dark:text-zinc-100' : 'border-transparent text-zinc-500 hover:bg-zinc-200/70 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>{name}</button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {tab === 'files' && saved && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
            <button type="button" disabled={busy} onClick={() => void (tab === 'health' ? loadHealth(true) : tab === 'tasks' ? loadTasks() : loadFile(fileName))} className={BTN}>{busy ? '处理中...' : '刷新'}</button>
            {tab === 'files' && (
              <button type="button" disabled={busy} onClick={() => void run(async () => { setSaved(false); await api.saveFile(fileName, content); setSaved(true); })} className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200">保存</button>
            )}
            {closeBtn}
          </div>
        </div>

        {tab === 'health' && health && (
          <div className="flex flex-col gap-1.5">
            <ProbeRow label="DB" probe={health.db} />
            <ProbeRow label="LLM" probe={health.llm} />
            <ProbeRow label="Judge" probe={health.judge} />
            <ProbeRow label="Search" probe={health.search} />
          </div>
        )}

        {tab === 'tasks' && (tasks.length === 0
          ? <div className="py-2 text-center text-xs text-zinc-400">暂无任务</div>
          : <div className="flex flex-col gap-1.5">
              {tasks.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-3 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">{t.title}</span>
                      <span className={BADGE}>{t.status}</span>
                      <span className={BADGE}>{t.scope}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                      <span>{new Date(t.runAt).toLocaleString('zh-CN', { hour12: false })}</span>
                      {t.intervalMs !== undefined && <span>每 {Math.round(t.intervalMs / 1000)}s</span>}
                      {t.error && <span className="text-rose-500">{t.error}</span>}
                    </div>
                  </div>
                  {t.status === 'pending' && (
                    <button type="button" disabled={busy} onClick={() => void run(async () => { await api.cancelTask(t.id); setTasks(await api.fetchTasks()); })} className={BTN}>取消</button>
                  )}
                </div>
              ))}
            </div>
        )}

        {tab === 'files' && (
          <textarea value={content} onChange={(e) => { setContent(e.target.value); if (saved) setSaved(false); }} disabled={busy} rows={8} spellCheck={false} className="w-full resize-y rounded-md border border-zinc-300 bg-white p-2.5 font-mono text-xs leading-relaxed outline-none focus:border-zinc-500 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950" />
        )}
      </div>
    </section>
  );
}
