import { useCallback, useEffect, useState } from 'react';
import { Bell, Cpu, History, PlusCircle, Settings, Sparkles } from 'lucide-react';
import type { AppSettings, BannedWordRule, Batch, SystemStatus, WsEvent } from '../../shared/types';
import { api } from './services/api';
import { useWorkbenchWs } from './hooks/useWorkbenchWs';
import { UploadPanel } from './components/UploadPanel';
import { ProgressBanner } from './components/ProgressBanner';
import { ReviewWorkbench } from './components/ReviewWorkbench';
import { HistoryArchive } from './components/HistoryArchive';
import { SettingsModal } from './components/SettingsModal';

type Tab = 'workbench' | 'history' | 'settings';

export default function App() {
  const [tab, setTab] = useState<Tab>('workbench');
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [bannedRules, setBannedRules] = useState<BannedWordRule[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [reminderToast, setReminderToast] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [st, cfg, bw, list] = await Promise.all([
      api.getStatus(),
      api.getSettings(),
      api.getBannedWords(),
      api.listBatches(),
    ]);
    setStatus(st);
    setSettings(cfg.settings);
    setBannedRules(bw.rules);
    setBatches(list.batches);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useWorkbenchWs((event: WsEvent) => {
    if (event.type === 'batch:updated') {
      setBatches((prev) => {
        const exists = prev.some((b) => b.id === event.batch.id);
        return exists
          ? prev.map((b) => (b.id === event.batch.id ? event.batch : b))
          : [event.batch, ...prev];
      });
      void api.getStatus().then(setStatus).catch(() => {});
    } else if (event.type === 'batch:log') {
      setBatches((prev) =>
        prev.map((b) =>
          b.id === event.batchId ? { ...b, logs: [...b.logs.slice(-150), event.log] } : b,
        ),
      );
    } else if (event.type === 'reminder:post_browse') {
      setReminderToast(event.message);
    }
  });

  const activeBatch = batches.find((b) => b.id === activeBatchId) || null;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FF2442] text-white shadow-sm">
              <Sparkles className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight text-stone-900">
                小红书服装出图与发布工作台
              </h1>
              <p className="text-[11px] text-stone-500">
                Muse 锁脸出图 · 1 平铺 + 3 对镜 · Antigravity 文案引擎
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status && (
              <>
                <span
                  title={status.antigravity.detail}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                    status.antigravity.connected
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-amber-50 text-amber-800'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  {status.antigravity.mode === 'antigravity'
                    ? '本机 Antigravity 已连接'
                    : status.antigravity.mode === 'gemini_api'
                      ? 'Gemini 备用模式'
                      : '离线关键词模式'}
                </span>
                <span className="rounded-full bg-stone-100 px-2.5 py-1 text-[11px] font-medium text-stone-700">
                  今日已发 {status.frequency.todayCount} / 3
                </span>
              </>
            )}

            <nav className="ml-1 flex items-center rounded-xl bg-stone-100 p-1 text-xs font-medium">
              <button
                type="button"
                onClick={() => setTab('workbench')}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition ${
                  tab === 'workbench' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'
                }`}
              >
                <PlusCircle className="h-3.5 w-3.5" />
                工作台
              </button>
              <button
                type="button"
                onClick={() => setTab('history')}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition ${
                  tab === 'history' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                历史归档 ({batches.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('settings')}
                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 transition ${
                  tab === 'settings' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'
                }`}
              >
                <Settings className="h-3.5 w-3.5" />
                设置
              </button>
            </nav>
          </div>
        </div>
      </header>

      {/* Post-browse reminder toast */}
      {reminderToast && (
        <div className="mx-auto mt-4 max-w-7xl px-4 sm:px-6">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900 shadow-sm">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{reminderToast}</span>
            </div>
            <button
              type="button"
              onClick={() => setReminderToast(null)}
              className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {tab === 'workbench' && (
          <div className="space-y-6">
            {activeBatch && (
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setActiveBatchId(null)}
                  className="text-xs font-medium text-stone-500 hover:text-stone-900"
                >
                  ← 新建另一套服装任务
                </button>
              </div>
            )}

            {!activeBatch && (
              <UploadPanel
                status={status}
                onCreated={(id) => {
                  setActiveBatchId(id);
                  void loadAll();
                }}
              />
            )}

            {activeBatch && (
              <>
                <ProgressBanner batch={activeBatch} onRefresh={() => void loadAll()} />
                {(activeBatch.status === 'READY_FOR_REVIEW' ||
                  activeBatch.status === 'DRAFT_SAVED' ||
                  activeBatch.status === 'PUBLISHED' ||
                  activeBatch.status === 'SCHEDULED') && (
                  <ReviewWorkbench
                    batch={activeBatch}
                    bannedRules={bannedRules}
                    readOnly={activeBatch.status !== 'READY_FOR_REVIEW'}
                    onUpdated={(updated) =>
                      setBatches((prev) =>
                        prev.map((b) => (b.id === updated.id ? updated : b)),
                      )
                    }
                  />
                )}
              </>
            )}
          </div>
        )}

        {tab === 'history' && (
          <HistoryArchive
            batches={batches}
            onOpenBatch={(id) => {
              setActiveBatchId(id);
              setTab('workbench');
            }}
            onRefresh={() => void loadAll()}
          />
        )}

        {tab === 'settings' && settings && (
          <SettingsModal
            settings={settings}
            bannedRules={bannedRules}
            onSaved={(s, r) => {
              setSettings(s);
              setBannedRules(r);
            }}
          />
        )}
      </main>
    </div>
  );
}
