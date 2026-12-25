import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Maximize2,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  BannedWordRule,
  Batch,
  FrequencyCheckResult,
  GoldenHourWindow,
  ImageAsset,
  ImageCategory,
  PublishMode,
  ReviewDraft,
} from '../../../shared/types';
import { api, fileUrl } from '../services/api';

interface ReviewWorkbenchProps {
  batch: Batch;
  bannedRules: BannedWordRule[];
  readOnly?: boolean;
  onUpdated: (batch: Batch) => void;
}

function findBannedMatches(text: string, rules: BannedWordRule[]) {
  const hits: BannedWordRule[] = [];
  for (const r of rules) {
    if (r.word && text.includes(r.word)) hits.push(r);
  }
  return hits;
}

function toDatetimeLocalValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ReviewWorkbench({
  batch,
  bannedRules,
  readOnly = false,
  onUpdated,
}: ReviewWorkbenchProps) {
  const [images, setImages] = useState<ImageAsset[]>(batch.images);
  const [review, setReview] = useState<ReviewDraft>(batch.review);
  const [newTag, setNewTag] = useState('');
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [supplementing, setSupplementing] = useState(false);
  const [freqWarning, setFreqWarning] = useState<FrequencyCheckResult | null>(null);
  const [error, setError] = useState('');
  const [copiedHook, setCopiedHook] = useState(false);

  useEffect(() => {
    setImages(batch.images);
    setReview(batch.review);
  }, [batch.id, batch.museRounds]);

  const selectedSorted = useMemo(
    () => images.filter((i) => i.selected).sort((a, b) => a.order - b.order),
    [images],
  );
  const unselected = useMemo(() => images.filter((i) => !i.selected), [images]);

  const titleLen = Array.from(review.title.trim()).length;
  const bannedHits = useMemo(
    () => findBannedMatches(`${review.title}\n${review.body}`, bannedRules),
    [review.title, review.body, bannedRules],
  );

  const activeVariant = batch.copyVariants.find((v) => v.id === review.selectedVariantId);
  const referenceTagSet = new Set(activeVariant?.referenceTags || []);

  const toggleImageSelect = (id: string) => {
    if (readOnly) return;
    setImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (!target) return prev;
      const existingOrdered = prev.filter((i) => i.selected).sort((a, b) => a.order - b.order);
      if (!target.selected && existingOrdered.length >= 5) {
        setError('单篇最多勾选 5 张图，请先取消 1 张再选');
        return prev;
      }
      setError('');

      // Preserve user's custom drag-and-drop cover order
      const nextSelectedIds = target.selected
        ? existingOrdered.filter((i) => i.id !== id).map((i) => i.id)
        : [...existingOrdered.map((i) => i.id), id];
      const orderMap = new Map(nextSelectedIds.map((itemId, idx) => [itemId, idx]));

      return prev.map((img) =>
        orderMap.has(img.id)
          ? { ...img, selected: true, order: orderMap.get(img.id)! }
          : { ...img, selected: false, order: 99 },
      );
    });
  };

  const reorderSelected = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= selectedSorted.length || fromIdx === toIdx) return;
    const reordered = [...selectedSorted];
    const [moved] = reordered.splice(fromIdx, 1);
    if (!moved) return;
    reordered.splice(toIdx, 0, moved);
    const orderMap = new Map(reordered.map((item, idx) => [item.id, idx]));
    setImages((prev) =>
      prev.map((img) => (orderMap.has(img.id) ? { ...img, order: orderMap.get(img.id)! } : img)),
    );
  };

  const cycleCategory = (id: string) => {
    const nextCat: Record<ImageCategory, ImageCategory> = {
      mirror_selfie: 'flatlay',
      flatlay: 'other',
      other: 'mirror_selfie',
    };
    setImages((prev) =>
      prev.map((img) => (img.id === id ? { ...img, category: nextCat[img.category] } : img)),
    );
  };

  const switchVariant = (variantId: string) => {
    const found = batch.copyVariants.find((v) => v.id === variantId);
    if (!found) return;
    setReview((prev) => ({
      ...prev,
      selectedVariantId: found.id,
      title: found.title,
      body: found.body,
      tags: [...found.tags],
      commentHook: found.commentHook,
    }));
  };

  const replaceAllBanned = () => {
    let nextTitle = review.title;
    let nextBody = review.body;
    for (const rule of bannedHits) {
      nextTitle = nextTitle.split(rule.word).join(rule.suggestion || '');
      nextBody = nextBody.split(rule.word).join(rule.suggestion || '');
    }
    setReview((prev) => ({ ...prev, title: nextTitle, body: nextBody }));
  };

  const addTag = () => {
    const clean = newTag.replace(/^#+/, '').trim();
    if (!clean) return;
    if (!review.tags.includes(clean)) {
      setReview((prev) => ({ ...prev, tags: [...prev.tags, clean] }));
    }
    setNewTag('');
  };

  const pickGoldenHour = async (win: GoldenHourWindow) => {
    try {
      const { scheduledFor } = await api.getGoldenHourSlot(win);
      setReview((prev) => ({ ...prev, publishMode: 'auto_scheduled', scheduledFor }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '计算黄金时段失败');
    }
  };

  const handleSupplement = async () => {
    setSupplementing(true);
    setError('');
    try {
      await api.saveReviewDraft(batch.id, review, images);
      await api.supplementMuse(batch.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发起补图失败');
    } finally {
      setSupplementing(false);
    }
  };

  const triggerPublish = async (ignoreFrequencyWarning = false) => {
    if (selectedSorted.length < 1) {
      setError('请至少勾选 1 张成图（建议选 3~5 张：3 对镜 + 1 平铺）');
      return;
    }
    if (!review.title.trim()) {
      setError('请填写笔记标题');
      return;
    }
    if (titleLen > 20) {
      setError('小红书标题不能超过 20 字，请精简后再发布');
      return;
    }
    if (review.publishMode === 'auto_scheduled') {
      if (!review.scheduledFor) {
        setError('请先选择定时发布时间或点击一个黄金时段按钮');
        return;
      }
      const targetMs = Date.parse(review.scheduledFor);
      if (Number.isNaN(targetMs) || targetMs - Date.now() < 2 * 60 * 60 * 1000) {
        setError('小红书原生定时发布需至少提前 2 小时，请选择更晚的时间');
        return;
      }
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await api.publishBatch(batch.id, {
        review,
        images,
        ignoreFrequencyWarning,
      });
      if (!res.started && res.warning) {
        setFreqWarning(res.warning);
      } else {
        setFreqWarning(null);
        const { batch: fresh } = await api.getBatch(batch.id);
        onUpdated(fresh);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交发布失败');
    } finally {
      setSubmitting(false);
    }
  };

  const publishModes: Array<{ value: PublishMode; title: string; desc: string }> = [
    {
      value: 'pause_on_publish',
      title: '填好停在发布页（推荐）',
      desc: '自动传图填词挂标签，等你扫一眼手动点发布，最稳防封',
    },
    {
      value: 'save_draft',
      title: '仅存小红书草稿',
      desc: '点击「存草稿」后直接结束，不计发频、不触发发后逛一逛',
    },
    {
      value: 'auto_scheduled',
      title: '小红书原生定时发布',
      desc: '调用创作者中心原生定时（提前 ≥ 2h），到点自动上线',
    },
    {
      value: 'auto_immediate',
      title: '自动立即发布',
      desc: '自动点击发布并保存回执截图',
    },
  ];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left: Image selection & cover ordering */}
      <section className="space-y-4 lg:col-span-6">
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-stone-900">
                左侧 · 挑图与首图排序（已选 {selectedSorted.length} 张 / 共 {images.length} 张）
              </h3>
              <p className="text-xs text-stone-500">
                推荐四图叙事：图1~3 对镜自拍（首图拉点击）→ 图4 平铺拆解（促收藏）。拖拽卡片可换序。
              </p>
            </div>
            <button
              type="button"
              disabled={readOnly || supplementing}
              onClick={() => void handleSupplement()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${supplementing ? 'animate-spin' : ''}`} />
              再跑一次 Muse 补图
            </button>
          </div>

          {/* Selected ordered strip */}
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-2">
            {selectedSorted.map((img, idx) => (
              <div
                key={img.id}
                draggable
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIndex !== null) reorderSelected(dragIndex, idx);
                  setDragIndex(null);
                }}
                className={`group relative overflow-hidden rounded-xl border-2 bg-stone-100 transition ${
                  idx === 0 ? 'border-[#FF2442] ring-2 ring-rose-100' : 'border-emerald-500/70'
                }`}
              >
                <div className="aspect-[3/4] w-full overflow-hidden">
                  <img
                    src={fileUrl(img.relativePath)}
                    alt={img.filename}
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="absolute left-2 top-2 flex flex-wrap gap-1">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold text-white shadow ${
                      idx === 0 ? 'bg-[#FF2442]' : 'bg-stone-900/80'
                    }`}
                  >
                    {idx === 0 ? '首图' : `图 ${idx + 1}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => cycleCategory(img.id)}
                    title="点击切换分类"
                    className="rounded-md bg-white/90 px-1.5 py-0.5 text-[10px] font-medium text-stone-800 shadow hover:bg-white"
                  >
                    {img.category === 'mirror_selfie'
                      ? '对镜自拍'
                      : img.category === 'flatlay'
                        ? '平铺图'
                        : '其他'}
                  </button>
                  <span className="rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] text-white">
                    R{img.round}
                  </span>
                </div>

                <div className="absolute right-2 top-2 flex gap-1">
                  <button
                    type="button"
                    aria-label="放大预览"
                    onClick={() => setZoomUrl(fileUrl(img.relativePath))}
                    className="rounded-full bg-black/60 p-1.5 text-white hover:bg-black"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="取消选中"
                    onClick={() => toggleImageSelect(img.id)}
                    className="rounded-full bg-emerald-600 p-1.5 text-white hover:bg-red-600"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex items-center justify-between bg-white px-2.5 py-1.5 text-[11px]">
                  <span className={img.isThreeToFour ? 'text-emerald-700' : 'text-amber-600'}>
                    {img.width && img.height ? `${img.width}×${img.height}` : '已下载'}{' '}
                    {img.isThreeToFour ? '· 3:4合拍' : '· 建议裁3:4'}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => reorderSelected(idx, idx - 1)}
                      className="rounded p-1 text-stone-600 hover:bg-stone-100 disabled:opacity-30"
                      aria-label="前移"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === selectedSorted.length - 1}
                      onClick={() => reorderSelected(idx, idx + 1)}
                      className="rounded p-1 text-stone-600 hover:bg-stone-100 disabled:opacity-30"
                      aria-label="后移"
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {unselected.length > 0 && (
            <div className="mt-5 border-t border-stone-100 pt-4">
              <p className="mb-2.5 text-xs font-medium text-stone-500">
                备选图片（点击勾选加入发布队列）
              </p>
              <div className="grid grid-cols-3 gap-2.5">
                {unselected.map((img) => (
                  <div
                    key={img.id}
                    onClick={() => toggleImageSelect(img.id)}
                    className="group relative cursor-pointer overflow-hidden rounded-xl border border-stone-200 bg-stone-100 opacity-80 transition hover:opacity-100"
                  >
                    <div className="aspect-[3/4]">
                      <img
                        src={fileUrl(img.relativePath)}
                        alt={img.filename}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <span className="absolute left-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                      R{img.round} · {img.category === 'flatlay' ? '平铺' : '对镜'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Image processing switches */}
          <div className="mt-5 space-y-2.5 rounded-xl bg-stone-50 p-3.5 text-xs">
            <p className="font-semibold text-stone-800">发布前画面合规处理</p>
            <label className="flex items-center gap-2 text-stone-700">
              <input
                type="checkbox"
                checked={review.imageOptions.cropToThreeFour}
                onChange={(e) =>
                  setReview((prev) => ({
                    ...prev,
                    imageOptions: { ...prev.imageOptions, cropToThreeFour: e.target.checked },
                  }))
                }
              />
              一键居中裁切为小红书高点击 3:4 竖图（1200×1600）
            </label>
            <label className="flex items-center gap-2 text-stone-700">
              <input
                type="checkbox"
                checked={review.imageOptions.hashTweak}
                onChange={(e) =>
                  setReview((prev) => ({
                    ...prev,
                    imageOptions: { ...prev.imageOptions, hashTweak: e.target.checked },
                  }))
                }
              />
              无损轻微像素/哈希微调（降低 AI 图被判重概率）
            </label>
            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-stone-700">
                <input
                  type="checkbox"
                  checked={review.imageOptions.coverCaptionEnabled}
                  onChange={(e) =>
                    setReview((prev) => ({
                      ...prev,
                      imageOptions: {
                        ...prev.imageOptions,
                        coverCaptionEnabled: e.target.checked,
                      },
                    }))
                  }
                />
                首图角落叠加极简穿搭花字（可选）
              </label>
              {review.imageOptions.coverCaptionEnabled && (
                <input
                  type="text"
                  value={review.imageOptions.coverCaptionText}
                  onChange={(e) =>
                    setReview((prev) => ({
                      ...prev,
                      imageOptions: {
                        ...prev.imageOptions,
                        coverCaptionText: e.target.value,
                      },
                    }))
                  }
                  placeholder="例如：早秋韩系｜梨形显瘦套装"
                  className="w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs"
                />
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Right: Copywriting, tags & publish controls */}
      <section className="space-y-4 lg:col-span-6">
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-stone-900">右侧 · 文案、标签与发布方式</h3>
            {batch.referenceKeyword && (
              <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] text-stone-600">
                参考热词：{batch.referenceKeyword}
                {batch.referenceFromCache ? '（命中24h缓存）' : ''}
              </span>
            )}
          </div>

          {/* 3 Copy Variant Tabs */}
          {batch.copyVariants.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {batch.copyVariants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => switchVariant(v.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition ${
                    review.selectedVariantId === v.id
                      ? 'bg-stone-900 text-white shadow-sm'
                      : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                  }`}
                >
                  {v.angleLabel}
                </button>
              ))}
            </div>
          )}

          {/* Banned-word alert */}
          {bannedHits.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4 shrink-0 text-red-600" />
                <span>
                  检测到 {bannedHits.length} 处敏感/违禁词：
                  {bannedHits.map((h) => `「${h.word}」`).join(' ')}
                </span>
              </div>
              <button
                type="button"
                onClick={replaceAllBanned}
                className="rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700"
              >
                一键替换违禁词
              </button>
            </div>
          )}

          <div className="mt-4 space-y-3.5">
            <div>
              <div className="flex items-center justify-between text-xs">
                <label className="font-medium text-stone-700">笔记标题（含搜索核心词）</label>
                <span className={titleLen > 20 ? 'font-bold text-red-600' : 'text-stone-400'}>
                  {titleLen} / 20
                </span>
              </div>
              <input
                type="text"
                value={review.title}
                onChange={(e) => setReview((prev) => ({ ...prev, title: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-stone-200 px-3 py-2 text-sm font-medium outline-none focus:border-rose-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700">正文内容</label>
              <textarea
                rows={6}
                value={review.body}
                onChange={(e) => setReview((prev) => ({ ...prev, body: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-stone-200 px-3 py-2 text-sm leading-relaxed outline-none focus:border-rose-400"
              />
            </div>

            {/* Tags */}
            <div>
              <label className="block text-xs font-medium text-stone-700">
                话题标签（发布时自动触发下拉真实话题绑定，带 ✨ 为近期高赞热帖同款）
              </label>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {review.tags.map((tag) => (
                  <span
                    key={tag}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
                      referenceTagSet.has(tag)
                        ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                        : 'bg-stone-100 text-stone-700'
                    }`}
                  >
                    {referenceTagSet.has(tag) && <Sparkles className="h-3 w-3" />}#{tag}
                    <button
                      type="button"
                      onClick={() =>
                        setReview((prev) => ({
                          ...prev,
                          tags: prev.tags.filter((t) => t !== tag),
                        }))
                      }
                      className="ml-0.5 text-stone-400 hover:text-stone-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addTag())}
                  placeholder="添加自定义标签，回车确认"
                  className="flex-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs outline-none focus:border-rose-400"
                />
                <button
                  type="button"
                  onClick={addTag}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加
                </button>
              </div>
            </div>

            {/* Comment Hook */}
            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-3">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-stone-700">
                  评论钩子 / 作者置顶自评（撬动 4 分评论权重）
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setReview((prev) => ({
                        ...prev,
                        body: prev.body.includes(prev.commentHook)
                          ? prev.body
                          : `${prev.body.trim()}\n\n${prev.commentHook}`,
                      }));
                    }}
                    className="text-[11px] font-medium text-rose-600 hover:underline"
                  >
                    追加到正文末尾
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(review.commentHook);
                      setCopiedHook(true);
                      setTimeout(() => setCopiedHook(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-600 hover:text-stone-900"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedHook ? '已复制' : '复制自评'}
                  </button>
                </div>
              </div>
              <textarea
                rows={2}
                value={review.commentHook}
                onChange={(e) => setReview((prev) => ({ ...prev, commentHook: e.target.value }))}
                className="mt-1.5 w-full rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-rose-400"
              />
            </div>

            {/* Publish Mode */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-stone-800">发布方式</label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {publishModes.map((m) => (
                  <label
                    key={m.value}
                    className={`cursor-pointer rounded-xl border p-2.5 transition ${
                      review.publishMode === m.value
                        ? 'border-[#FF2442] bg-rose-50/50'
                        : 'border-stone-200 hover:border-stone-300'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="publishMode"
                        checked={review.publishMode === m.value}
                        onChange={() => setReview((prev) => ({ ...prev, publishMode: m.value }))}
                      />
                      <span className="text-xs font-semibold text-stone-900">{m.title}</span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-stone-500">{m.desc}</p>
                  </label>
                ))}
              </div>

              {review.publishMode === 'auto_scheduled' && (
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-stone-700">穿搭黄金时段（带随机分钟抖动）：</span>
                    <button
                      type="button"
                      onClick={() => void pickGoldenHour('morning')}
                      className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs hover:border-rose-300"
                    >
                      早 07:30-08:30
                    </button>
                    <button
                      type="button"
                      onClick={() => void pickGoldenHour('noon')}
                      className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs hover:border-rose-300"
                    >
                      午 12:00-13:00
                    </button>
                    <button
                      type="button"
                      onClick={() => void pickGoldenHour('evening')}
                      className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-xs hover:border-rose-300"
                    >
                      晚 18:30-21:30
                    </button>
                  </div>
                  <input
                    type="datetime-local"
                    disabled={readOnly}
                    value={toDatetimeLocalValue(review.scheduledFor)}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) {
                        setReview((prev) => ({ ...prev, scheduledFor: undefined }));
                        return;
                      }
                      const parsed = new Date(val);
                      if (!Number.isNaN(parsed.getTime())) {
                        setReview((prev) => ({ ...prev, scheduledFor: parsed.toISOString() }));
                      }
                    }}
                    className="w-full rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs"
                  />
                </div>
              )}
            </div>

            {/* Post-browse selector */}
            {review.publishMode !== 'save_draft' && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
                <p className="font-semibold text-stone-800">发布后「安全逛一逛」策略</p>
                <div className="mt-2 flex flex-wrap gap-4">
                  <label className="flex items-center gap-1.5 text-stone-700">
                    <input
                      type="radio"
                      name="postBrowseMode"
                      checked={review.postBrowseMode === 'manual_reminder'}
                      onChange={() =>
                        setReview((prev) => ({ ...prev, postBrowseMode: 'manual_reminder' }))
                      }
                    />
                    弹窗提醒我自己逛 3~5 分钟（零风控，推荐）
                  </label>
                  <label className="flex items-center gap-1.5 text-stone-700">
                    <input
                      type="radio"
                      name="postBrowseMode"
                      checked={review.postBrowseMode === 'assisted_readonly'}
                      onChange={() =>
                        setReview((prev) => ({ ...prev, postBrowseMode: 'assisted_readonly' }))
                      }
                    />
                    辅助只读浏览 2~3 篇穿搭帖并回采评论词（禁点赞评论）
                  </label>
                </div>
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>
          )}

          <div className="mt-5 flex items-center justify-end gap-3">
            {readOnly ? (
              <span className="rounded-xl bg-stone-100 px-4 py-2 text-xs font-medium text-stone-600">
                当前批次已完成（{batch.status}），审核台处于只读归档视图以防止重复发布
              </span>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void triggerPublish(false)}
                className="inline-flex items-center gap-2 rounded-xl bg-[#FF2442] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#e51f3b] disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {submitting ? '正在执行…' : '审核通过 · 送入小红书创作者中心'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Lightbox zoom modal */}
      {zoomUrl && (
        <div
          onClick={() => setZoomUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6"
        >
          <img
            src={zoomUrl}
            alt="放大预览"
            className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain shadow-2xl"
          />
        </div>
      )}

      {/* Frequency guard warning modal */}
      {freqWarning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h4 className="text-base font-semibold text-stone-900">发频安全提醒</h4>
            <p className="mt-2 text-sm text-stone-600">{freqWarning.message}</p>
            <p className="mt-2 text-xs text-stone-400">
              为避免单账号短时间密集发布触发限流，建议间隔 ≥ 2 小时或改用「存草稿 / 原生定时发布」。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFreqWarning(null)}
                className="rounded-lg border border-stone-200 px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                先等等 / 改排期
              </button>
              <button
                type="button"
                onClick={() => void triggerPublish(true)}
                className="rounded-lg bg-[#FF2442] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#e51f3b]"
              >
                已知晓，继续发送
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
