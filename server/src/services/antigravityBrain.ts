import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CleanupPolicy,
  CopyVariant,
  ImageCategory,
  OutfitProfile,
  SearchCacheEntry,
} from '../../../shared/types.js';
import { config } from '../config.js';

interface AntigravityBrainOptions {
  lsAddress?: string;
  csrfToken?: string;
  projectId?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  brainDir?: string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  fetchFn?: typeof fetch;
}

interface ConversationResponse {
  id?: string;
  conversation?: { id?: string; state?: { runState?: string } };
  state?: { runState?: string };
}

export function extractJsonFromText<T>(raw: string): T | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();

  // Try fenced JSON blocks first
  const fenceMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fenceMatches.length - 1; i >= 0; i -= 1) {
    const candidate = fenceMatches[i]?.[1]?.trim();
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as T;
    } catch {
      // keep trying
    }
  }

  // Try whole text, or whichever outermost delimiter ('[' vs '{') appears earliest first
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const objStart = trimmed.indexOf('{');
    const objEnd = trimmed.lastIndexOf('}');
    const arrStart = trimmed.indexOf('[');
    const arrEnd = trimmed.lastIndexOf(']');

    const candidates: Array<{ start: number; end: number }> = [];
    if (arrStart !== -1 && arrEnd > arrStart) {
      candidates.push({ start: arrStart, end: arrEnd });
    }
    if (objStart !== -1 && objEnd > objStart) {
      candidates.push({ start: objStart, end: objEnd });
    }
    candidates.sort((a, b) => a.start - b.start);

    for (const c of candidates) {
      try {
        return JSON.parse(trimmed.slice(c.start, c.end + 1)) as T;
      } catch {
        // try next
      }
    }
  }

  return null;
}

function clampTitle(raw: string): string {
  const chars = Array.from(raw.trim());
  return chars.length <= 20 ? raw.trim() : chars.slice(0, 20).join('');
}

function normalizeTag(t: string): string {
  return t.replace(/^#+/, '').replace(/\s+/g, '').trim();
}

export class AntigravityBrain {
  private readonly lsAddress: string;
  private readonly csrfToken: string;
  private readonly projectId: string;
  private readonly geminiApiKey: string;
  private readonly geminiModel: string;
  private readonly brainDir: string;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: AntigravityBrainOptions = {}) {
    this.lsAddress = options.lsAddress ?? config.antigravityLsAddress;
    this.csrfToken = options.csrfToken ?? config.antigravityCsrfToken;
    this.projectId = options.projectId ?? config.antigravityProjectId;
    this.geminiApiKey = options.geminiApiKey ?? config.geminiApiKey;
    this.geminiModel = options.geminiModel ?? config.geminiModel;
    this.brainDir = options.brainDir ?? path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.maxPollAttempts = options.maxPollAttempts ?? 60;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private hasAntigravity(): boolean {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  private async callRpc<T>(
    method: string,
    body: Record<string, unknown>,
    timeoutMs = 8000,
  ): Promise<T> {
    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': this.csrfToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`ConversationService/${method} returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async checkConnection(): Promise<{
    connected: boolean;
    mode: 'antigravity' | 'gemini_api' | 'fallback';
    detail: string;
  }> {
    if (this.hasAntigravity()) {
      try {
        await this.callRpc('ListConversations', { pageSize: 1, includeArchived: false }, 2500);
        return {
          connected: true,
          mode: 'antigravity',
          detail: '已连接本机 Antigravity 模型（直接复用当前对话模型，无需独立 API Key）',
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '连接失败';
        if (this.geminiApiKey) {
          return {
            connected: true,
            mode: 'gemini_api',
            detail: `本机 Antigravity 暂不可达（${msg}），已切换至备用 Gemini API`,
          };
        }
        return {
          connected: false,
          mode: 'fallback',
          detail: `本机 Antigravity 暂不可达（${msg}），当前可使用手动关键词 + 模板模式`,
        };
      }
    }

    if (this.geminiApiKey) {
      return {
        connected: true,
        mode: 'gemini_api',
        detail: `已启用独立 Gemini API 备用模式（${this.geminiModel}）`,
      };
    }

    return {
      connected: false,
      mode: 'fallback',
      detail: '未检测到 Antigravity 会话环境，可在上传页填 2~3 个关键词使用模板模式',
    };
  }

  private readLatestReplyFromTranscript(conversationId: string): string {
    const logPath = path.join(
      this.brainDir,
      conversationId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (!fs.existsSync(logPath)) return '';
    try {
      const lines = fs.readFileSync(logPath, 'utf-8').split('\n').filter(Boolean);
      let latest = '';
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { type?: string; content?: string };
          if (parsed.type === 'PLANNER_RESPONSE' && parsed.content) {
            latest = parsed.content;
          }
        } catch {
          // ignore bad line
        }
      }
      return latest;
    } catch {
      return '';
    }
  }

  private async cleanupConversation(conversationId: string, policy: CleanupPolicy): Promise<void> {
    if (!conversationId || policy === 'keep') return;
    try {
      if (policy === 'delete') {
        await this.callRpc('DeleteConversation', { conversationId }, 5000);
      } else {
        await this.callRpc(
          'UpdateConversation',
          { conversationId, annotations: { archived: true } },
          5000,
        );
      }
    } catch {
      // best-effort cleanup
    }
  }

  private async runAntigravityJsonTask<T>(input: {
    title: string;
    prompt: string;
    outputPath: string;
    model: string;
    cleanupPolicy: CleanupPolicy;
  }): Promise<T | null> {
    if (!this.hasAntigravity()) return null;

    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });
    if (fs.existsSync(input.outputPath)) {
      fs.unlinkSync(input.outputPath);
    }

    let conversationId = '';
    try {
      const payload: Record<string, unknown> = {
        title: input.title,
        model: input.model || 'flash',
        tags: ['xhs-muse-workbench'],
        prompt: [{ text: input.prompt }],
      };
      if (this.projectId) {
        payload.projectId = this.projectId;
      }

      const created = await this.callRpc<ConversationResponse>('CreateConversation', payload, 10000);
      conversationId = created.conversation?.id || created.id || '';
      if (!conversationId) return null;

      let runState = created.conversation?.state?.runState || 'RUN_STATE_RUNNING';
      for (let attempt = 0; attempt < this.maxPollAttempts && runState === 'RUN_STATE_RUNNING'; attempt += 1) {
        await new Promise((r) => setTimeout(r, this.pollIntervalMs));
        const polled = await this.callRpc<ConversationResponse>('GetConversation', { conversationId }, 5000);
        runState = polled.state?.runState || polled.conversation?.state?.runState || 'RUN_STATE_IDLE';
      }

      // Priority 1: JSON written directly to outputPath
      if (fs.existsSync(input.outputPath)) {
        const raw = fs.readFileSync(input.outputPath, 'utf-8');
        const parsed = extractJsonFromText<T>(raw);
        if (parsed !== null) return parsed;
      }

      // Priority 2: fallback parse JSON from transcript.jsonl
      const reply = this.readLatestReplyFromTranscript(conversationId);
      return extractJsonFromText<T>(reply);
    } catch {
      return null;
    } finally {
      if (conversationId) {
        await this.cleanupConversation(conversationId, input.cleanupPolicy);
      }
    }
  }

  private async callGeminiJson<T>(prompt: string, imagePaths: string[] = []): Promise<T | null> {
    if (!this.geminiApiKey) return null;
    try {
      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      for (const imgPath of imagePaths) {
        if (!fs.existsSync(imgPath)) continue;
        const ext = path.extname(imgPath).toLowerCase();
        const mimeType =
          ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: fs.readFileSync(imgPath).toString('base64'),
          },
        });
      }

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        this.geminiModel,
      )}:generateContent?key=${encodeURIComponent(this.geminiApiKey)}`;
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text =
        data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('\n')
          .trim() || '';
      return extractJsonFromText<T>(text);
    } catch {
      return null;
    }
  }

  private async runJsonTaskWithFallback<T>(input: {
    title: string;
    prompt: string;
    imagePaths?: string[];
    outputPath: string;
    model: string;
    cleanupPolicy: CleanupPolicy;
  }): Promise<T | null> {
    if (this.hasAntigravity()) {
      const agy = await this.runAntigravityJsonTask<T>(input);
      if (agy !== null) return agy;
    }
    if (this.geminiApiKey) {
      return this.callGeminiJson<T>(input.prompt, input.imagePaths || []);
    }
    return null;
  }

  private buildFallbackProfile(userNote?: string, manualKeywords?: string[]): OutfitProfile {
    const kws = (manualKeywords || []).map((k) => k.trim()).filter(Boolean);
    const note = (userNote || '').trim();
    const category = kws[0] || (note ? note.slice(0, 12) : '气质穿搭套装');
    const searchKw = kws.length > 0 ? `${kws.slice(0, 2).join(' ')} 穿搭` : `${category} 穿搭`;
    return {
      category,
      colors: ['百搭色系'],
      fabric: '舒适质感面料',
      fit: '日常显瘦版型',
      styleTags: kws.length > 1 ? kws.slice(1, 4) : ['韩系日常', '氛围感穿搭'],
      painPoints: ['遮肉显瘦', '修饰比例'],
      searchKeywords: [searchKw],
    };
  }

  async analyzeOutfit(input: {
    batchId: string;
    imagePaths: string[];
    userNote?: string;
    manualKeywords?: string[];
    outputPath: string;
    model: string;
    cleanupPolicy: CleanupPolicy;
  }): Promise<OutfitProfile> {
    const fallback = this.buildFallbackProfile(input.userNote, input.manualKeywords);
    if (!this.hasAntigravity() && !this.geminiApiKey) {
      return fallback;
    }

    const prompt = [
      '你是资深小红书女装穿搭运营专家。请用 read_file 查看以下本地服装原图：',
      ...input.imagePaths.map((p) => `- ${p}`),
      input.userNote ? `用户补充备注：${input.userNote}` : '',
      input.manualKeywords?.length ? `用户关键词：${input.manualKeywords.join('、')}` : '',
      '',
      `请将分析结果以纯 JSON 写入文件 ${input.outputPath}，并在最终回复中也输出同一份 JSON（字段不可缺失）：`,
      '{"category":"具体服装品类","colors":["主色"],"fabric":"面料质感","fit":"版型剪裁","styleTags":["风格词1","风格词2"],"painPoints":["身材痛点/显瘦点1","点2"],"searchKeywords":["小红书搜索核心词1","核心词2"]}',
    ]
      .filter(Boolean)
      .join('\n');

    const parsed = await this.runJsonTaskWithFallback<Partial<OutfitProfile>>({
      title: `[XHS工作台] ${input.batchId} 服装建档`,
      prompt,
      imagePaths: input.imagePaths,
      outputPath: input.outputPath,
      model: input.model,
      cleanupPolicy: input.cleanupPolicy,
    });

    const asStrArr = (val: unknown, fb: string[]) =>
      Array.isArray(val)
        ? val.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : fb;

    if (!parsed || typeof parsed.category !== 'string' || !parsed.category.trim()) return fallback;
    const colors = asStrArr(parsed.colors, fallback.colors);
    const styleTags = asStrArr(parsed.styleTags, fallback.styleTags);
    const painPoints = asStrArr(parsed.painPoints, fallback.painPoints);
    const searchKeywords = asStrArr(parsed.searchKeywords, fallback.searchKeywords);

    return {
      category: parsed.category.trim(),
      colors: colors.length > 0 ? colors : fallback.colors,
      fabric:
        typeof parsed.fabric === 'string' && parsed.fabric.trim()
          ? parsed.fabric.trim()
          : fallback.fabric,
      fit:
        typeof parsed.fit === 'string' && parsed.fit.trim() ? parsed.fit.trim() : fallback.fit,
      styleTags: styleTags.length > 0 ? styleTags : fallback.styleTags,
      painPoints: painPoints.length > 0 ? painPoints : fallback.painPoints,
      searchKeywords: searchKeywords.length > 0 ? searchKeywords : fallback.searchKeywords,
    };
  }

  async classifyGeneratedImages(input: {
    batchId: string;
    imagePaths: string[];
    outputPath: string;
    model: string;
    cleanupPolicy: CleanupPolicy;
  }): Promise<Record<string, ImageCategory>> {
    const fallback: Record<string, ImageCategory> = {};
    input.imagePaths.forEach((p, idx) => {
      // Heuristic fallback: first or last is flatlay, rest mirror_selfie
      fallback[path.basename(p)] = idx === input.imagePaths.length - 1 && input.imagePaths.length >= 2
        ? 'flatlay'
        : 'mirror_selfie';
    });

    if ((!this.hasAntigravity() && !this.geminiApiKey) || input.imagePaths.length === 0) {
      return fallback;
    }

    const prompt = [
      '请用 read_file 查看以下生成的穿搭图片，判断每张图是 "flatlay"（平铺图）、"mirror_selfie"（对镜自拍图）还是 "other"：',
      ...input.imagePaths.map((p) => `- ${p}`),
      '',
      `请将结果以 JSON 对象（key 为文件名，value 为 "flatlay" | "mirror_selfie" | "other"）写入 ${input.outputPath}，并在最终回复中输出该 JSON。`,
    ].join('\n');

    const parsed = await this.runJsonTaskWithFallback<Record<string, string>>({
      title: `[XHS工作台] ${input.batchId} 图片归类`,
      prompt,
      imagePaths: input.imagePaths,
      outputPath: input.outputPath,
      model: input.model,
      cleanupPolicy: input.cleanupPolicy,
    });

    if (!parsed) return fallback;
    const result: Record<string, ImageCategory> = { ...fallback };
    for (const p of input.imagePaths) {
      const base = path.basename(p);
      const val = parsed[base] || parsed[p];
      if (val === 'flatlay' || val === 'mirror_selfie' || val === 'other') {
        result[base] = val;
      }
    }
    return result;
  }

  private buildFallbackCopyVariants(
    profile: OutfitProfile,
    reference: SearchCacheEntry | null,
    corpusQuestions: string[],
  ): CopyVariant[] {
    const refTags = Array.from(
      new Set(
        (reference?.details || [])
          .flatMap((d) => d.tags || [])
          .map(normalizeTag)
          .filter(Boolean),
      ),
    );
    const refComments = [
      ...(reference?.details || []).flatMap((d) => d.comments || []),
      ...corpusQuestions,
    ]
      .map((c) => c.trim())
      .filter(Boolean);

    const primaryStyle = profile.styleTags[0] || '韩系日常';
    const primaryPain = profile.painPoints[0] || '遮肉显瘦';
    const primaryColor = profile.colors[0] || '温柔色';
    const baseTags = Array.from(
      new Set(
        [
          '每日穿搭',
          'ootd每日穿搭',
          '对镜拍',
          ...refTags.slice(0, 3),
          ...profile.styleTags.map(normalizeTag),
          ...profile.painPoints.map(normalizeTag),
        ].filter(Boolean),
      ),
    ).slice(0, 8);

    const hookHint = refComments[0]
      ? `很多姐妹问“${refComments[0].slice(0, 16)}”，这套实测对小个子和微胖都很友好！你们平时更喜欢搭乐福鞋还是德训鞋？`
      : '这套你们觉得配乐福鞋还是德训鞋更有感觉？评论区告诉我～';

    return [
      {
        id: 'variant-pain-point',
        angle: 'pain_point',
        angleLabel: '方案A · 显瘦干货向',
        title: clampTitle(`${primaryPain}！这件${profile.category}真绝`),
        body: [
          `姐妹们！挖到一套把${primaryPain}拿捏死死的${profile.category}✨`,
          `${primaryColor}实物特别显白，${profile.fabric}上身软糯不臃肿，${profile.fit}直接把比例拉满。`,
          `对镜拍了几个角度+尾图平铺拆解，照着抄作业完全不踩雷！`,
        ].join('\n\n'),
        tags: baseTags,
        referenceTags: refTags.slice(0, 6),
        commentHook: hookHint,
      },
      {
        id: 'variant-ootd-vibe',
        angle: 'ootd_vibe',
        angleLabel: '方案B · OOTD氛围向',
        title: clampTitle(`今日OOTD｜${primaryStyle}${profile.category}`),
        body: [
          `今天的对镜自拍是温柔到心坎里的${primaryStyle}🫧`,
          `很喜欢这件${profile.category}的${profile.fabric}垂感，简简单单一套出门就很有松弛感。`,
          `最后一张放了平铺单品图，喜欢这种干净氛围感的姐妹记得先码住～`,
        ].join('\n\n'),
        tags: baseTags,
        referenceTags: refTags.slice(0, 6),
        commentHook: '今天的配饰搭得怎么样？下期想看哪种风格的平铺+对镜分享呀？',
      },
      {
        id: 'variant-scene-outfit',
        angle: 'scene_outfit',
        angleLabel: '方案C · 通勤约会场景向',
        title: clampTitle(`通勤约会一套搞定｜${profile.category}`),
        body: [
          `早上多睡十分钟的秘诀就是备好一套闭眼穿的${profile.category}👜`,
          `${profile.fit}上班利落不拘束，下班直接去约会喝咖啡也超上镜，${primaryColor}怎么拍都高级。`,
          `整理了 3 个实拍角度 + 单品平铺，不知道明天穿什么直接照搬！`,
        ].join('\n\n'),
        tags: baseTags,
        referenceTags: refTags.slice(0, 6),
        commentHook: '自评补充：日常尺码正码拍就行，微胖梨形姐妹也能放心穿！需要看细节的评论区喊我～',
      },
    ];
  }

  async generateCopyVariants(input: {
    batchId: string;
    profile: OutfitProfile;
    reference: SearchCacheEntry | null;
    corpusQuestions: string[];
    outputPath: string;
    model: string;
    cleanupPolicy: CleanupPolicy;
  }): Promise<CopyVariant[]> {
    const fallback = this.buildFallbackCopyVariants(
      input.profile,
      input.reference,
      input.corpusQuestions,
    );
    if (!this.hasAntigravity() && !this.geminiApiKey) {
      return fallback;
    }

    const refSummary = input.reference
      ? {
          keyword: input.reference.keyword,
          topTitles: input.reference.cards.slice(0, 10).map((c) => `${c.title} (${c.likes}赞)`),
          referenceTags: Array.from(
            new Set(input.reference.details.flatMap((d) => d.tags || [])),
          ).slice(0, 15),
          hotComments: input.reference.details.flatMap((d) => d.comments || []).slice(0, 10),
        }
      : null;

    const prompt = [
      '你是小红书头部女装穿搭博主兼爆款运营专家。请结合以下服装档案与近期小红书对标热帖，创作 3 套风格迥异的小红书图文笔记方案：',
      `服装档案：${JSON.stringify(input.profile)}`,
      refSummary ? `小红书对标参考：${JSON.stringify(refSummary)}` : '暂无对标参考，请结合穿搭高转化经验创作。',
      input.corpusQuestions.length > 0
        ? `历史评论区高频提问：${input.corpusQuestions.slice(0, 8).join(' / ')}`
        : '',
      '',
      '硬性要求：',
      '1. 输出 3 套方案，angle 依次为 "pain_point"（显瘦干货向）、"ootd_vibe"（日常OOTD氛围向）、"scene_outfit"（通勤约会场景向）。',
      '2. 每套 title 必须 ≤ 20 个字，自然埋入搜索关键词；严禁出现“最、第一、绝对、100%、加微信、淘宝”等违禁极限词或导流词。',
      '3. tags 为 6~8 个不含 # 号的话题词，按“大词 + 场景风格词 + 身材痛点长尾词”组合。',
      '4. 每套提供 commentHook（适合放文末提问或作者置顶自评的互动钩子，撬动高权重评论）。',
      `5. 将纯 JSON 数组写入 ${input.outputPath}，并在最终回复中也输出该 JSON 数组，元素结构：`,
      '[{"id":"variant-1","angle":"pain_point","angleLabel":"方案A · 显瘦干货向","title":"...","body":"...","tags":["..."],"referenceTags":["..."],"commentHook":"..."}]',
    ]
      .filter(Boolean)
      .join('\n');

    const parsed = await this.runJsonTaskWithFallback<Array<Record<string, unknown>>>({
      title: `[XHS工作台] ${input.batchId} 文案与标签生成`,
      prompt,
      outputPath: input.outputPath,
      model: input.model,
      cleanupPolicy: input.cleanupPolicy,
    });

    if (!Array.isArray(parsed) || parsed.length === 0) {
      return fallback;
    }

    const refTags = Array.from(
      new Set((input.reference?.details || []).flatMap((d) => d.tags || []).map(normalizeTag)),
    );

    const asStr = (val: unknown, fb: string) =>
      typeof val === 'string' && val.trim().length > 0 ? val.trim() : fb;

    return parsed.slice(0, 3).map((item, idx) => {
      const fb = fallback[idx] ?? fallback[0]!;
      const rawTags = Array.isArray(item?.tags)
        ? item.tags
            .filter((t): t is string => typeof t === 'string')
            .map(normalizeTag)
            .filter(Boolean)
            .slice(0, 10)
        : [];
      const rawRefTags = Array.isArray(item?.referenceTags)
        ? item.referenceTags
            .filter((t): t is string => typeof t === 'string')
            .map(normalizeTag)
            .filter(Boolean)
        : [];
      return {
        id: asStr(item?.id, `variant-${idx + 1}`),
        angle:
          item?.angle === 'pain_point' ||
          item?.angle === 'ootd_vibe' ||
          item?.angle === 'scene_outfit'
            ? item.angle
            : fb.angle,
        angleLabel: asStr(item?.angleLabel, fb.angleLabel),
        title: clampTitle(asStr(item?.title, fb.title)),
        body: asStr(item?.body, fb.body),
        tags: rawTags.length > 0 ? rawTags : fb.tags,
        referenceTags: rawRefTags.length > 0 ? rawRefTags : refTags.slice(0, 6),
        commentHook: asStr(item?.commentHook, fb.commentHook),
      };
    });
  }
}
