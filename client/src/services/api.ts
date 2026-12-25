import type {
  AppSettings,
  BannedWordRule,
  Batch,
  CheckpointAction,
  FrequencyCheckResult,
  GoldenHourWindow,
  ImageAsset,
  ReviewDraft,
  SystemStatus,
} from '../../../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export function fileUrl(relativePath: string | undefined): string {
  if (!relativePath) return '';
  return `/api/files/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
}

export const api = {
  getStatus: () => requestJson<SystemStatus>('/api/status'),
  getSettings: () => requestJson<{ settings: AppSettings }>('/api/settings'),
  updateSettings: (patch: Partial<AppSettings>) =>
    requestJson<{ settings: AppSettings }>('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  getBannedWords: () => requestJson<{ rules: BannedWordRule[] }>('/api/banned-words'),
  saveBannedWords: (rules: BannedWordRule[]) =>
    requestJson<{ rules: BannedWordRule[] }>('/api/banned-words', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rules }),
    }),
  openBrowserLogin: (target: 'muse' | 'xhs') =>
    requestJson<{ ok: boolean; url: string }>('/api/browser/open-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target }),
    }),
  getGoldenHourSlot: (window: GoldenHourWindow) =>
    requestJson<{ scheduledFor: string }>('/api/schedule/golden-hour', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ window }),
    }),
  listBatches: () => requestJson<{ batches: Batch[] }>('/api/batches'),
  getBatch: (id: string) => requestJson<{ batch: Batch }>(`/api/batches/${encodeURIComponent(id)}`),
  createBatch: async (input: { files: File[]; userNote: string; manualKeywords: string }) => {
    const form = new FormData();
    input.files.forEach((f) => form.append('images', f));
    form.append('userNote', input.userNote);
    form.append('manualKeywords', input.manualKeywords);
    return requestJson<{ batch: Batch }>('/api/batches', {
      method: 'POST',
      body: form,
    });
  },
  supplementMuse: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/batches/${encodeURIComponent(id)}/supplement-muse`, {
      method: 'POST',
    }),
  resolveCheckpoint: (id: string, action: CheckpointAction) =>
    requestJson<{ ok: boolean }>(`/api/batches/${encodeURIComponent(id)}/checkpoint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    }),
  retryBatch: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/batches/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
    }),
  saveReviewDraft: (id: string, review: ReviewDraft, images: ImageAsset[]) =>
    requestJson<{ batch: Batch }>(`/api/batches/${encodeURIComponent(id)}/review`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review, images }),
    }),
  publishBatch: (
    id: string,
    payload: { review: ReviewDraft; images: ImageAsset[]; ignoreFrequencyWarning?: boolean },
  ) =>
    requestJson<{ started: boolean; warning?: FrequencyCheckResult }>(
      `/api/batches/${encodeURIComponent(id)}/publish`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
};
