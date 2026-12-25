import { useMemo, useRef, useState } from 'react';
import { Upload, Sparkles, ExternalLink, X, AlertCircle } from 'lucide-react';
import type { SystemStatus } from '../../../shared/types';
import { api } from '../services/api';

interface UploadPanelProps {
  status: SystemStatus | null;
  onCreated: (batchId: string) => void;
}

export function UploadPanel({ status, onCreated }: UploadPanelProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [userNote, setUserNote] = useState('');
  const [manualKeywords, setManualKeywords] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const previews = useMemo(
    () => files.map((f) => ({ name: f.name, url: URL.createObjectURL(f) })),
    [files],
  );

  const isFallbackMode = status?.antigravity.mode === 'fallback';

  const appendFiles = (incoming: FileList | File[]) => {
    const valid = Array.from(incoming).filter((f) => f.type.startsWith('image/'));
    setFiles((prev) => [...prev, ...valid].slice(0, 4));
    setError('');
  };

  const handleSubmit = async () => {
    if (files.length === 0) {
      setError('请先上传至少 1 张服装原图（最多 4 张）');
      return;
    }
    if (isFallbackMode && !manualKeywords.trim()) {
      setError('当前未连接本机 Antigravity 模型，请填写 2~3 个服装关键词以便生成文案与检索热词');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const { batch } = await api.createBatch({ files, userNote, manualKeywords });
      setFiles([]);
      setUserNote('');
      setManualKeywords('');
      onCreated(batch.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建任务失败');
    } finally {
      setSubmitting(false);
    }
  };

  const openLogin = async (target: 'muse' | 'xhs') => {
    try {
      await api.openBrowserLogin(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : '唤起浏览器失败');
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-stone-900">上传一套服装 · 开启出图与找文案</h2>
            <p className="mt-1 text-sm text-stone-500">
              拖入服装原图（单套图、上下装拆图或档口实拍，最多 4 张），系统将直通建档并并行驱动 Muse 出图与小红书对标文案生成。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void openLogin('muse')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              登录 Muse
            </button>
            <button
              type="button"
              onClick={() => void openLogin('xhs')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              登录小红书
            </button>
          </div>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            appendFiles(e.dataTransfer.files);
          }}
          onClick={() => inputRef.current?.click()}
          className={`mt-5 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 transition ${
            dragActive
              ? 'border-rose-400 bg-rose-50/60'
              : 'border-stone-300 bg-stone-50/70 hover:border-stone-400 hover:bg-stone-50'
          }`}
        >
          <Upload className="h-8 w-8 text-stone-400" />
          <p className="mt-3 text-sm font-medium text-stone-700">点击选择或直接拖拽服装图片到这里</p>
          <p className="mt-1 text-xs text-stone-400">支持 JPG / PNG / WebP，单套最多 4 张</p>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => e.target.files && appendFiles(e.target.files)}
          />
        </div>

        {previews.length > 0 && (
          <div className="mt-4 grid grid-cols-4 gap-3">
            {previews.map((p, idx) => (
              <div
                key={`${p.name}-${idx}`}
                className="group relative aspect-[3/4] overflow-hidden rounded-xl border border-stone-200 bg-stone-100"
              >
                <img src={p.url} alt={p.name} className="h-full w-full object-cover" />
                <button
                  type="button"
                  aria-label="移除图片"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFiles((prev) => prev.filter((_, i) => i !== idx));
                  }}
                  className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-white opacity-90 hover:bg-black"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-stone-700">
              补充一句穿搭卖点（可选，不填也能自动识图）
            </label>
            <input
              type="text"
              value={userNote}
              onChange={(e) => setUserNote(e.target.value)}
              placeholder="例如：韩系慵懒风灰色针织开衫，适合 160 梨形身材早秋通勤"
              className="mt-1.5 w-full rounded-xl border border-stone-200 px-3.5 py-2.5 text-sm outline-none focus:border-rose-400 focus:ring-2 focus:ring-rose-100"
            />
          </div>

          {isFallbackMode && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
              <label className="block text-xs font-semibold text-amber-900">
                服装核心关键词（离线降级必填，逗号分隔）
              </label>
              <input
                type="text"
                value={manualKeywords}
                onChange={(e) => setManualKeywords(e.target.value)}
                placeholder="例如：灰色针织开衫, 早秋韩系, 梨形显瘦"
                className="mt-1.5 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm outline-none focus:border-amber-500"
              />
            </div>
          )}
        </div>

        {error && (
          <div className="mt-4 flex items-center gap-2 rounded-xl bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-6 flex items-center justify-end">
          <button
            type="button"
            disabled={submitting || files.length === 0}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#FF2442] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#e51f3b] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {submitting ? '正在提交…' : '开始出图并备文案'}
          </button>
        </div>
      </div>
    </div>
  );
}
