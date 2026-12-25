import type { BannedWordMatch, BannedWordRule } from '../../../shared/types.js';

export const XHS_MAX_TITLE_LENGTH = 20;

export function scanBannedWords(text: string, rules: BannedWordRule[]): BannedWordMatch[] {
  if (!text || rules.length === 0) return [];
  const matches: BannedWordMatch[] = [];

  for (const rule of rules) {
    const word = rule.word.trim();
    if (!word) continue;
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(word, from);
      if (idx === -1) break;
      matches.push({
        word,
        category: rule.category,
        suggestion: rule.suggestion,
        index: idx,
      });
      from = idx + word.length;
    }
  }

  return matches.sort((a, b) => a.index - b.index);
}

export function replaceBannedWords(text: string, rules: BannedWordRule[]): string {
  let result = text;
  const sorted = [...rules]
    .filter((r) => r.word.trim().length > 0)
    .sort((a, b) => b.word.length - a.word.length);

  for (const rule of sorted) {
    if (!rule.word) continue;
    result = result.split(rule.word).join(rule.suggestion || '');
  }
  return result;
}

export function checkTitleLength(title: string): { length: number; ok: boolean } {
  const length = Array.from(title.trim()).length;
  return { length, ok: length > 0 && length <= XHS_MAX_TITLE_LENGTH };
}
