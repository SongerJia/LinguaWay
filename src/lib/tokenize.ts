import { activeProfile, type LangCode } from "./lang.ts";

/**
 * 正文分词与断句：英语按字母词，日语优先用 Intl.Segmenter（浏览器/Node 22 均可用），
 * 没有时退回"假名 + 汉字 + 字母数字"连读。都返回原文里的 [index, index + word.length)，
 * 便于 WordText 用 dataset.o 定位偏移。
 */

export const WORD_RE_EN = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
/** 日语的兜底分词：连续假名/汉字/长音符 ー、々 与字母数字算一个词；标点空白不算 */
export const WORD_RE_JA = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々ーA-Za-z0-9]+/gu;
export const BLANK_RE = /\{\{(\d+)\}\}/g;

export interface Token {
  word: string;
  index: number;
}

const segmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("ja", { granularity: "word" })
    : null;

/** 按语言把文本切成可查词的 token（返回原串里的偏移） */
export function tokenizeWords(text: string, lang: LangCode = activeProfile().code): Token[] {
  const out: Token[] = [];
  if (!text) return out;
  if (lang === "ja") {
    if (segmenter) {
      for (const seg of segmenter.segment(text)) {
        // isWordLike 会排除空白和纯标点；假名/汉字/字母数字都算词
        if (!seg.isWordLike) continue;
        out.push({ word: seg.segment, index: seg.index });
      }
      return out;
    }
    for (const m of text.matchAll(WORD_RE_JA)) out.push({ word: m[0], index: m.index! });
    return out;
  }
  for (const m of text.matchAll(WORD_RE_EN)) out.push({ word: m[0], index: m.index! });
  return out;
}

/**
 * 取出 index 所在的那句话。
 * 英语：沿用旧逻辑（句末标点后必须有空白或到结尾才算一句，空白处 {{n}} 占位换成 "____"）。
 * 日语：句子之间通常没有空格，。！？!? 后直接是下一句；空位用等长全角下划线占位，偏移不变。
 */
export function sentenceAt(text: string, index: number, lang: LangCode = activeProfile().code): string {
  if (lang === "ja") {
    const clean = text.replace(BLANK_RE, (m) => "＿".repeat(m.length));
    const ends = /[。！？!?]["”’」』）)]?/g;
    let start = 0;
    let end = clean.length;
    let m: RegExpExecArray | null;
    while ((m = ends.exec(clean))) {
      const stop = m.index + m[0].length;
      if (stop <= index) start = stop;
      else {
        end = stop;
        break;
      }
    }
    return clean.slice(start, end).trim();
  }
  const clean = text.replace(BLANK_RE, "____");
  const ends = /[.!?。！？]["”’)]?(?=\s|$)/g;
  let start = 0;
  let end = clean.length;
  let m: RegExpExecArray | null;
  while ((m = ends.exec(clean))) {
    const stop = m.index + m[0].length;
    if (stop <= index) start = stop;
    else {
      end = stop;
      break;
    }
  }
  return clean.slice(start, end).trim();
}
