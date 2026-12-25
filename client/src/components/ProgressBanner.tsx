import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, SkipForward, RotateCcw } from 'lucide-react';
import type { Batch, CheckpointAction } from '../../../shared/types';
import { api, fileUrl } from '../services/api';

interface ProgressBannerProps {
  batch: Batch;
  onRefresh: () => void;
}

const STEPS = [
  { key: 'ANALYZING', label: '1. 服装建档' },
  { key: 'GENERATING', label: '2. Muse出图 & 找文案' },
  { key: 'READY_FOR_REVIEW', label: '3. 图文同屏终审' },
  { key: 'PUBLISHING', label: '4. 小红书发布' },
  { key: 'POST_BROWSE', label: '5. 发后逛一逛' },
] as const;

function activeStepIndex(status: Batch['status']): number {
  switch (status) {
    case 'DRAFT':
    case 'ANALYZING':
      return 0;
    case 'GENERATING':
      return 1;
    case 'READY_FOR_REVIEW':
      return 2;
    case 'PUBLISHING':
    case 'WAITING_MANUAL_PUBLISH':
    case 'DRAFT_SAVED':
    case 'SCHEDULED':
      return 3;
    case 'POST_BROWSE':
    case 'PUBLISHED':
      return 4;
    default:
      return 1;
  }
}

export function ProgressBanner({ batch, onRefresh }: ProgressBannerProps) {
  const stepIdx = activeStepIndex(batch.status);
  const isBusy =
    batch.status === 'ANALYZING' ||
    batch.status === 'GENERATING' ||
    batch.status === 'PUBLISHING' ||
    batch.status === 'POST_BROWSE';

  const handleCheckpoint = async (action: CheckpointAction) => {
    await api.resolveCheckpoint(batch.id, action);
    onRefresh();
  };

  const handleRetry = async () => {
    await api.retryBatch(batch.id);
    onRefresh();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {isBusy ? (
              <Loader2 className="h-5 w-5 animate-spin text-[#FF2442]" />
            ) : batch.status === 'PUBLISHED' ||
              batch.status === 'DRAFT_SAVED' ||
              batch.status === 'SCHEDULED' ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600" />
            ) : null}
            <div>
              <h3 className="text-sm font-semibold text-stone-900">
                {batch.profile?.category || batch.userNote || batch.id}
              </h3>
              <p className="text-xs text-stone-500">当前状态：{batch.status}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {STEPS.map((s, idx) => (
              <span
                key={s.key}
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                  idx < stepIdx
                    ? 'bg-emerald-50 text-emerald-700'
                    : idx === stepIdx
                      ? 'bg-rose-50 text-[#FF2442] ring-1 ring-rose-200'
                      : 'bg-stone-100 text-stone-400'
                }`}
              >
                {s.label}
              </span>
            ))}
          </div>
        </div>

        {batch.status === 'WAITING_MANUAL_PUBLISH' && (
          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
            <p className="font-semibold">已填好小红书创作者中心，请手动完成最后一步</p>
            <p className="mt-1 text-xs text-rose-700">
              图片、标题、正文与话题标签已全部就位。请切到已弹出的浏览器窗口扫一眼后点击「发布」，系统检测到发布成功会自动截回执图并归档。
            </p>
          </div>
        )}

        {batch.status === 'WAITING_HUMAN' && batch.checkpoint && (
          <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="flex-1 space-y-3">
                <div>
                  <p className="text-sm font-semibold text-amber-950">需要你协助处理（人工介入节点）</p>
                  <p className="mt-1 text-xs text-amber-900">{batch.checkpoint.reason}</p>
                </div>

                {batch.checkpoint.screenshotRelativePath && (
                  <img
                    src={fileUrl(batch.checkpoint.screenshotRelativePath)}
                    alt="当前浏览器状态截图"
                    className="max-h-64 rounded-lg border border-amber-200 bg-white object-contain"
                  />
                )}

                <div className="flex flex-wrap gap-2">
                  {batch.checkpoint.stage === 'XHS_PUBLISH_CONFIRM' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCheckpoint('confirm_published')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        确认已发布 / 已排期
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCheckpoint('return_to_review')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        未发布，退回审核台
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCheckpoint('continue')}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        已登录/已验证，继续
                      </button>
                      {batch.checkpoint.allowRescan && (
                        <button
                          type="button"
                          onClick={() => void handleCheckpoint('rescan')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                        >
                          重新扫描当前页面结果
                        </button>
                      )}
                      {batch.checkpoint.allowSkipScrape && (
                        <button
                          type="button"
                          onClick={() => void handleCheckpoint('skip_scrape')}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                        >
                          <SkipForward className="h-3.5 w-3.5" />
                          跳过采集直接生成文案
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {batch.status === 'FAILED' && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4">
            <div className="text-xs text-red-800">
              <p className="font-semibold">任务在 {batch.lastFailedStage || '执行'} 阶段中止</p>
              <p className="mt-1">{batch.errorMessage}</p>
            </div>
            <button
              type="button"
              onClick={() => void handleRetry()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              从失败处重试
            </button>
          </div>
        )}

        {batch.logs.length > 0 && (
          <div className="mt-4 max-h-36 overflow-y-auto rounded-xl bg-stone-950 p-3 font-mono text-[11px] text-stone-200">
            {batch.logs.slice(-15).map((log, i) => (
              <div
                key={`${log.timestamp}-${i}`}
                className={
                  log.level === 'error'
                    ? 'text-red-400'
                    : log.level === 'warn'
                      ? 'text-amber-300'
                      : 'text-stone-300'
                }
              >
                <span className="mr-2 text-stone-500">
                  {new Date(log.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
                {log.message}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
