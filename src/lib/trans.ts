/**
 * 句子译文层（docs/设计任务-I轮-听力与译文与小窗.md §0）：public/papers/trans/<id>.json，由数据线 scripts/build_trans.py 生成。
 * 卷面句子（words.json 的 pages[].s）和听力原文句子（audio.segments[].lines[].text）用同一个键：
 *   norm = NFKC → 小写 → 非 [a-z0-9] 的连续字符换成一个空格 → 去两头空格
 *   key  = norm 的 FNV-1a 32 位，8 位小写十六进制
 * Python 那边是 scripts/trans_key.py，两边的单测都用 "Hello,  World!" → "hello world" → d58b3fa7。
 * 句子的规范化规则按当前学习语言走（lang.ts 的 LangProfile；英语规则与改造前一致），
 * 本文件只依赖 lang.ts，Node 能直接跑它的单测（src/lib/trans.test.mjs）。
 */

import { parseJsonText } from "./paperIndexParse.ts";
import { activeProfile } from "./lang.ts";

/** 卷面 JSON / 词框 / 译文 / 解析统一数据版本号：更新数据后递增即可同时穿透浏览器磁盘缓存与 SW 缓存 */
export const PAPER_DATA_VER = "20261205a";

/**
 * 句子规范化：按当前学习语言分派。
 * 英语：只留小写字母和数字，中间一个空格（与改造前逐字一致）；
 * 日语：保留假名/汉字/长音符，去标点与空白。句键算法（FNV-1a）不变。
 */
export function normSentence(text: string): string {
  return activeProfile().normalizeSentence(text);
}

/** 句子的键：FNV-1a 32 位，逐 UTF-8 字节算（英语规范化后只剩 ASCII，与旧算法逐字一致；日语与 scripts/trans_key.py 对齐） */
export function sentenceKey(text: string): string {
  const s = normSentence(text);
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(s)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** 译文层文件 */
export interface TransFile {
  id: string;
  by: "ai" | string; // 现在全是 AI 译文，界面上标"AI 译文"
  version: number;
  sentences: Record<string, string>;
}

const cache = new Map<string, Promise<TransFile | null>>();

/**
 * 取一套卷的译文层。文件不存在、取不到、不是 JSON（开发服务器对不存在的路径会回 index.html）都当没有译文，返回 null，不报错。
 * 同一套只取一次；取失败（断网）的下次再试
 */
export function loadTrans(paperId: string): Promise<TransFile | null> {
  let p = cache.get(paperId);
  if (!p) {
    p = fetch(`/papers/trans/${encodeURIComponent(paperId)}.json?v=${PAPER_DATA_VER}`)
      .then(async (r) => {
        if (!r.ok || !/json/i.test(r.headers.get("content-type") ?? "")) return null;
        const data = parseJsonText<TransFile>(await r.text());
        return data && typeof data.sentences === "object" ? data : null;
      })
      .catch(() => {
        cache.delete(paperId);
        return null;
      });
    cache.set(paperId, p);
  }
  return p;
}

/** 查词卡「本句义」数据（scripts/build_gloss.py 生成）：句子键 → {词（小写原形）: "vt. 表达"} */
export interface GlossFile {
  id: string;
  version: number;
  sentences: Record<string, Record<string, string>>;
}

const glossCache = new Map<string, Promise<GlossFile | null>>();

/** 取一套卷的本句义数据，取法和 loadTrans 一样：没有、取不到都当没有 */
export function loadGloss(paperId: string): Promise<GlossFile | null> {
  let p = glossCache.get(paperId);
  if (!p) {
    p = fetch(`/papers/gloss/${encodeURIComponent(paperId)}.json?v=${PAPER_DATA_VER}`)
      .then(async (r) => {
        if (!r.ok || !/json/i.test(r.headers.get("content-type") ?? "")) return null;
        const data = parseJsonText<GlossFile>(await r.text());
        return data && typeof data.sentences === "object" ? data : null;
      })
      .catch(() => {
        glossCache.delete(paperId);
        return null;
      });
    glossCache.set(paperId, p);
  }
  return p;
}

/** 本句义数据里这句、这个词的释义（词键按当前语言规范化） */
export function findGloss(file: GlossFile | null | undefined, sentence: string, word: string): string | null {
  return file?.sentences[sentenceKey(sentence)]?.[activeProfile().normalizeWord(word)] ?? null;
}

/** 界面查一句译文的结果：ready 为假是译文层还在取；取完了 text 为 null 就是这句没有译文 */
export interface TransResult {
  text: string | null;
  ready: boolean;
}
export type TransLookup = (sentence: string) => TransResult;

/** 在译文层里找一句的译文；没有返回 null */
export function findTrans(file: TransFile | null | undefined, text: string): string | null {
  if (!file || !text.trim()) return null;
  return file.sentences[sentenceKey(text)] ?? null;
}
