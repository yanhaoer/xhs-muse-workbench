import { useState } from 'react';
import { Plus, Save, Trash2, ExternalLink } from 'lucide-react';
import type {
  AppSettings,
  BannedWordRule,
  CleanupPolicy,
  PostBrowseMode,
  PublishMode,
} from '../../../shared/types';
import { api } from '../services/api';

interface SettingsModalProps {
  settings: AppSettings;
  bannedRules: BannedWordRule[];
  onSaved: (settings: AppSettings, rules: BannedWordRule[]) => void;
}

export function SettingsModal({ settings, bannedRules, onSaved }: SettingsModalProps) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [rules, setRules] = useState<BannedWordRule[]>(bannedRules);
  const [newWord, setNewWord] = useState('');
  const [newSuggestion, setNewSuggestion] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState('');

  const handleSave = async () => {
    setSaving(true);
    setSavedNotice('');
    try {
      const [{ settings: nextSettings }, { rules: nextRules }] = await Promise.all([
        api.updateSettings(form),
        api.saveBannedWords(rules),
      ]);
      onSaved(nextSettings, nextRules);
      setSavedNotice('设置已保存并立即生效');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-stone-900">工作台核心设置（单账号一期）</h2>
            <p className="text-xs text-stone-500">
              管理 Muse 锁脸空间地址、本机 Antigravity 模型档位、默认发布与安全逛一逛策略。
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void api.openBrowserLogin('muse')}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              登录 Muse
            </button>
            <button
              type="button"
              onClick={() => void api.openBrowserLogin('xhs')}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              登录小红书
            </button>
          </div>
        </div>

        <div className="space-y-4 text-xs">
          <div>
            <label className="block font-medium text-stone-700">Muse 锁脸穿搭空间 URL</label>
            <input
              type="url"
              value={form.museArtifactUrl}
              onChange={(e) => setForm((p) => ({ ...p, museArtifactUrl: e.target.value }))}
              className="mt-1 w-full rounded-xl border border-stone-200 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block font-medium text-stone-700">
                本机 Antigravity 模型档位（默认复用当前对话模型）
              </label>
              <input
                type="text"
                value={form.antigravityModel}
                onChange={(e) => setForm((p) => ({ ...p, antigravityModel: e.target.value }))}
                placeholder="flash / pro / 或具体模型名"
                className="mt-1 w-full rounded-xl border border-stone-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-medium text-stone-700">临时任务会话清理策略</label>
              <select
                value={form.cleanupPolicy}
                onChange={(e) =>
                  setForm((p) => ({ ...p, cleanupPolicy: e.target.value as CleanupPolicy }))
                }
                className="mt-1 w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm"
              >
                <option value="archive">完成后自动归档（推荐，不占左侧列表）</option>
                <option value="delete">完成后自动删除</option>
                <option value="keep">保留在对话列表中</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block font-medium text-stone-700">默认发布方式</label>
              <select
                value={form.defaultPublishMode}
                onChange={(e) =>
                  setForm((p) => ({ ...p, defaultPublishMode: e.target.value as PublishMode }))
                }
                className="mt-1 w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm"
              >
                <option value="pause_on_publish">填好停在发布页等你点发布（推荐）</option>
                <option value="save_draft">仅存小红书草稿</option>
                <option value="auto_scheduled">小红书原生定时发布</option>
                <option value="auto_immediate">自动立即发布</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-stone-700">默认发后「安全逛一逛」模式</label>
              <select
                value={form.defaultPostBrowseMode}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    defaultPostBrowseMode: e.target.value as PostBrowseMode,
                  }))
                }
                className="mt-1 w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm"
              >
                <option value="manual_reminder">弹窗提醒我自己逛 3~5 分钟（零风控）</option>
                <option value="assisted_readonly">辅助只读浏览 2~3 篇穿搭帖并回采热词</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-stone-700">
            <input
              type="checkbox"
              checked={form.coverCaptionEnabledByDefault}
              onChange={(e) =>
                setForm((p) => ({ ...p, coverCaptionEnabledByDefault: e.target.checked }))
              }
            />
            默认开启首图角落极简花字贴标
          </label>
        </div>

        {/* Banned words editor */}
        <div className="border-t border-stone-100 pt-5">
          <h3 className="text-sm font-semibold text-stone-900">小红书违禁词与替换建议库</h3>
          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={newWord}
              onChange={(e) => setNewWord(e.target.value)}
              placeholder="违禁词（如：全网第一）"
              className="flex-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs"
            />
            <input
              type="text"
              value={newSuggestion}
              onChange={(e) => setNewSuggestion(e.target.value)}
              placeholder="建议替换词（如：宝藏单品）"
              className="flex-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                if (!newWord.trim()) return;
                setRules((prev) => [
                  { word: newWord.trim(), category: 'custom', suggestion: newSuggestion.trim() },
                  ...prev,
                ]);
                setNewWord('');
                setNewSuggestion('');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <Plus className="h-3.5 w-3.5" />
              新增
            </button>
          </div>

          <div className="mt-3 max-h-48 overflow-y-auto divide-y divide-stone-100 rounded-xl border border-stone-200">
            {rules.map((r, idx) => (
              <div
                key={`${r.word}-${idx}`}
                className="flex items-center justify-between px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-red-700">{r.word}</span>
                  <span className="mx-2 text-stone-400">→</span>
                  <span className="text-emerald-700">{r.suggestion || '（直接删去）'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-stone-400 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2">
          <span className="text-xs text-emerald-700">{savedNotice}</span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-2 rounded-xl bg-stone-900 px-5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
}
