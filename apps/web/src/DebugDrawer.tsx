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

function ProbeRow({ label, probe }: { label: string; probe: ProbeResult }) {
  const disabled = probe.enabled === false;
  const dot = disabled ? 'bg-ink-muted' : probe.ok ? 'bg-emerald-500' : 'bg-rose-500';
  return (
    <div className="flex items-center justify-between gap-3 rounded-control border border-line bg-canvas px-2.5 py-1.5 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="font-medium text-ink">{label}</span>
        {probe.name && <span className="truncate text-ink-muted">{probe.name}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {disabled && <span className="text-ink-muted">未启用</span>}
        {probe.ms !== undefined && <span className="font-mono text-[11px] text-ink-muted">{probe.ms}ms</span>}
        {probe.error && <span className="max-w-44 truncate text-rose-500">{probe.error}</span>}
      </div>
    </div>
  );
}

/** 右侧浮层设置抽屉：通用（服务地址 / Token / 主动提醒）｜调试（状态 / 任务 / 文件）。 */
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
    <div onClick={onClose} className="fixed inset-0 z-40 flex justify-end" style={{ background: 'var(--k-backdrop)', backdropFilter: 'blur(2px)' }}>
      <aside onClick={(e) => e.stopPropagation()} className="k-overlay-panel flex h-full w-full max-w-md flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            {([['general', '通用'], ['debug', '调试']] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => onTabChange(id)} className={`k-pill py-1 ${tab === id ? 'k-pill-active' : ''}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {tab === 'general' && saved && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
            {tab === 'general' && <button type="button" disabled={!dirty} onClick={() => saveGeneral()} className="k-btn k-btn-primary">保存</button>}
            {tab === 'debug' && <button type="button" disabled={busy} onClick={() => void loadDebug(true)} className="k-btn">{busy ? '刷新中…' : '刷新'}</button>}
            <button type="button" onClick={onClose} className="k-btn border-transparent px-2 py-1 text-sm">×</button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {tab === 'general' ? (
            <form onSubmit={saveGeneral} className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-ink-muted">服务地址</span>
                <input value={urlDraft} onChange={(e) => { setUrlDraft(e.target.value); setDirty(true); setSaved(false); }} placeholder={defaultServerUrl} className="k-input w-full" />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-ink-muted">Token</span>
                <input type="password" value={tokenDraft} onChange={(e) => { setTokenDraft(e.target.value); setDirty(true); setSaved(false); }} placeholder="KERO_TOKEN" autoComplete="off" className="k-input w-full" />
              </label>
              <div className="flex items-center justify-between rounded-control border border-line bg-canvas px-3 py-2 text-xs">
                <span className="text-ink-secondary">主动提醒（Pulse）</span>
                <button type="button" disabled={pulseBusy} onClick={onTogglePulse} className={`k-chip ${pulseEnabled ? 'k-chip-active' : ''}`}>
                  {pulseEnabled ? '开' : '关'}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-4">
              {health && (
                <div className="flex flex-col gap-1.5">
                  <ProbeRow label="DB" probe={health.db} />
                  <ProbeRow label="LLM" probe={health.llm} />
                  <ProbeRow label="Judge" probe={health.judge} />
                </div>
              )}
              <div className="space-y-2">
                <div className="text-xs font-medium text-ink-muted">任务（{tasks.length}）</div>
                <div className="space-y-1.5 rounded-card border border-line bg-canvas p-2.5">
                  {tasks.length === 0 ? <div className="py-2 text-center text-xs text-ink-muted">暂无任务</div> : tasks.map((t) => (
                    <div key={t.id} className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium text-ink">{t.title}</span>
                        <span className="k-chip py-0 text-[10px]">{t.status}</span>
                        {t.error && <span className="truncate text-rose-500">{t.error}</span>}
                      </div>
                      {t.status === 'pending' && (
                        <button type="button" disabled={busy} onClick={() => void run(async () => { await api.cancelTask(t.id); setTasks(await api.fetchTasks()); })} className="k-btn py-0.5">取消</button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex gap-1">
                    {FILES.map((name) => (
                      <button key={name} type="button" onClick={() => { setFileName(name); setFileSaved(false); }} className={`k-chip py-0.5 text-[11px] ${fileName === name ? 'k-chip-active' : ''}`}>
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    {fileSaved && <span className="text-[11px] text-emerald-600 dark:text-emerald-400">已保存</span>}
                    <button type="button" disabled={busy} onClick={() => void run(async () => { setFileSaved(false); await api.saveFile(fileName, content); setFileSaved(true); })} className="k-btn k-btn-primary py-0.5">保存</button>
                  </div>
                </div>
                <textarea value={content} onChange={(e) => { setContent(e.target.value); if (fileSaved) setFileSaved(false); }} disabled={busy} rows={10} spellCheck={false} className="k-input w-full resize-y font-mono text-xs leading-relaxed disabled:opacity-60" />
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
