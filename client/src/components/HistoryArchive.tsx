import { useState } from 'react';
import { Copy, Film, Eye, RotateCcw } from 'lucide-react';
import type { Batch } from '../../../shared/types';
import { api, fileUrl } from '../services/api';

interface HistoryArchiveProps {
  batches: Batch[];
  onOpenBatch: (batchId: string) => void;
  onRefresh: () => void;
}

const STATUS_LABELS: Record<Batch['status'], { label: string; tone: string }> = {
  DRAFT: { label: '草稿', tone: 'bg-stone-100 text-stone-600' },
  ANALYZING: { label: '识图建档中', tone: 'bg-blue-50 text-blue-700' },
  GENERATING: { label: 'Muse出图/找文案中', tone: 'bg-blue-50 text-blue-700' },
  WAITING_HUMAN: { label: '待人工处理', tone: 'bg-amber-50 text-amber-800' },
  READY_FOR_REVIEW: { label: '待审核', tone: 'bg-rose-50 text-[#FF2442]' },
  PUBLISHING: { label: '填入发布中', tone: 'bg-blue-50 text-blue-700' },
  WAITING_MANUAL_PUBLISH: { label: '等你点发布', tone: 'bg-rose-50 text-[#FF2442]' },
  POST_BROWSE: { label: '安全逛一逛中', tone: 'bg-emerald-50 text-emerald-700' },
  PUBLISHED: { label: '已发布', tone: 'bg-emerald-50 text-emerald-700' },
  DRAFT_SAVED: { label: '已存草稿', tone: 'bg-stone-200 text-stone-700' },
  SCHEDULED: { label: '已原生定时', tone: 'bg-violet-50 text-violet-700' },
  FAILED: { label: '执行异常', tone: 'bg-red-50 text-red-700' },
};

export function HistoryArchive({ batches, onOpenBatch, onRefresh }: HistoryArchiveProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);

  if (batches.length === 0) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center text-sm text-stone-500">
        还没有历史批次，先去「工作台」上传一套服装试试吧。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {batches.map((b) => {
        const badge = STATUS_LABELS[b.status];
        const selectedImgs = b.images.filter((i) => i.selected).sort((a, b2) => a.order - b2.order);
        const thumb = selectedImgs[0]?.relativePath || b.images[0]?.relativePath || b.sourceImages[0];

        return (
          <div
            key={b.id}
            className="flex flex-col gap-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center"
          >
            <div className="h-28 w-21 shrink-0 overflow-hidden rounded-xl bg-stone-100">
              {thumb && (
                <img src={fileUrl(thumb)} alt={b.id} className="h-full w-full object-cover" />
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.tone}`}>
                  {badge.label}
                </span>
                <span className="truncate text-sm font-semibold text-stone-900">
                  {b.review.title || b.profile?.category || b.userNote || b.id}
                </span>
              </div>

              <p className="line-clamp-2 text-xs text-stone-500">
                {b.review.body || b.userNote || '尚未生成正文'}
              </p>

              <div className="flex flex-wrap items-center gap-3 text-[11px] text-stone-400">
                <span>创建：{new Date(b.createdAt).toLocaleString('zh-CN')}</span>
                <span>成图：{selectedImgs.length || b.images.length} 张</span>
                {b.videos.length > 0 && (
                  <a
                    href={fileUrl(b.videos[0]?.relativePath)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-rose-600 hover:underline"
                  >
                    <Film className="h-3.5 w-3.5" />
                    归档视频 ({b.videos.length})
                  </a>
                )}
                {b.scheduledFor && (
                  <span>定时：{new Date(b.scheduledFor).toLocaleString('zh-CN')}</span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {b.receiptRelativePath && (
                <button
                  type="button"
                  onClick={() => setReceiptUrl(fileUrl(b.receiptRelativePath))}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  <Eye className="h-3.5 w-3.5" />
                  回执截图
                </button>
              )}
              {b.review.body && (
                <button
                  type="button"
                  onClick={() => {
                    const full = `${b.review.title}\n\n${b.review.body}\n\n${b.review.tags
                      .map((t) => `#${t}`)
                      .join(' ')}`;
                    void navigator.clipboard.writeText(full);
                    setCopiedId(b.id);
                    setTimeout(() => setCopiedId(null), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedId === b.id ? '已复制' : '复制文案'}
                </button>
              )}
              {b.status === 'FAILED' && (
                <button
                  type="button"
                  onClick={async () => {
                    await api.retryBatch(b.id);
                    onRefresh();
                    onOpenBatch(b.id);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重试
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenBatch(b.id)}
                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
              >
                打开
              </button>
            </div>
          </div>
        );
      })}

      {receiptUrl && (
        <div
          onClick={() => setReceiptUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
        >
          <img
            src={receiptUrl}
            alt="发布回执截图"
            className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
