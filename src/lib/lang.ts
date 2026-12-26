import type { ExamId } from "./papers";

/**
 * 多语言抽象层：把原来写死"英语"的几处（句子规范化、词键、录音 slug、口音→系统语音语言、
 * 词典数据目录、有没有词根/短语语料、默认备考目标）收拢成一份 LangProfile，
 * 按当前学习语言（settings.language）运行时分派。
 * 英语分支的规则与改造前逐字一致，不改变任何已有行为。
 */
export type LangCode = "en" | "ja";

export interface LangAccent {
  /** 存进 settings.accent 的值 */
  id: string;
  /** 界面显示名 */
  label: string;
  /** 系统语音语言标签：en-US / en-GB / ja-JP */
  lang: string;
}

export interface LangProfile {
  code: LangCode;
  /** 界面显示名：英语 / 日语 */
  name: string;
  /** 词典数据根目录：分片、词书、词根、短语表都在它下面。英语沿用 /dict，旧数据路径不变 */
  dictBase: string;
  /** 当前语言的真题核心释义文件（英语在仓库根 /dict-core.json） */
  coreDictUrl: string;
  /** 有没有词根词源 / 短语表这些小语料（日语暂时没有） */
  hasRoots: boolean;
  hasPhrases: boolean;
  /** 有没有口语训练台（英语有 CET-SET/考研复试/雅思口语题库；日语能力考不设口语科目） */
  hasSpeaking: boolean;
  /** 有没有考试例句语料（英语有；日语暂无） */
  hasExamples: boolean;
  /** 可选口音（settings.accent 的取值） */
  accents: LangAccent[];
  /** 没设 targetExam 时的默认备考目标 */
  defaultExam: ExamId;
  /** 是否用有道在线发音（英语独占；其他语言走系统语音） */
  youdaoSpeak: boolean;
  /** 是否播 /audio/words/<accent>/<slug>.mp3 的单词真人录音（英语独占） */
  recording: boolean;
  /** 试听用的示例词 / 示例句 */
  sampleWord: string;
  sampleSentence: string;
  /** 句子规范化：sentenceKey 的输入（同一句译文层 / 本句义层的键） */
  normalizeSentence(text: string): string;
  /** 词键规范化：本句义层里按词查表用 */
  normalizeWord(word: string): string;
  /** 录音文件名 slug */
  audioSlug(text: string): string;
  /** 词典分片名：按词的首字符分片 */
  shardOf(word: string): string;
}

const EN_NORMALIZE_SENTENCE = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** 日语没有词间空格：保留假名、汉字、长音符 ー 与数字字母，标点和空白全部去掉 */
const JA_KANA_KANJI = /[^\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}a-z0-9ー々]+/gu;
const JA_NORMALIZE_SENTENCE = (text: string) => text.normalize("NFKC").toLowerCase().replace(JA_KANA_KANJI, "");

const EN_SHARD = (word: string) => {
  const s = word[0];
  return s >= "a" && s <= "z" ? s : "_";
};

/** 日语按首字符码位每 512 一桶分片（假名 → ja-18，汉字 → ja-27…ja-50），和将来的日词典构建脚本对齐 */
const JA_SHARD = (word: string) => {
  const cp = word.codePointAt(0) ?? 0;
  return `ja-${Math.floor(cp / 512).toString(16).padStart(2, "0")}`;
};

export const LANGS: Record<LangCode, LangProfile> = {
  en: {
    code: "en",
    name: "英语",
    dictBase: "/dict",
    coreDictUrl: "/dict-core.json",
    hasRoots: true,
    hasSpeaking: true,
    hasPhrases: true,
    hasExamples: true,
    accents: [
      { id: "us", label: "美音", lang: "en-US" },
      { id: "uk", label: "英音", lang: "en-GB" },
    ],
    defaultExam: "cet6",
    youdaoSpeak: true,
    recording: true,
    sampleWord: "pronunciation",
    sampleSentence: "Practice makes perfect.",
    normalizeSentence: EN_NORMALIZE_SENTENCE,
    normalizeWord: (w) => w.toLowerCase().replace(/[^a-z'’-]/g, ""),
    audioSlug: (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""),
    shardOf: EN_SHARD,
  },
  ja: {
    code: "ja",
    name: "日语",
    dictBase: "/dict/ja",
    coreDictUrl: "/dict/ja/core.json",
    hasRoots: false,
    hasSpeaking: false,
    hasPhrases: false,
    hasExamples: false,
    accents: [{ id: "jp", label: "日语", lang: "ja-JP" }],
    defaultExam: "jlpt-n3",
    youdaoSpeak: false,
    recording: false,
    sampleWord: "はつおん",
    sampleSentence: "毎日少しずつ練習しましょう。",
    normalizeSentence: JA_NORMALIZE_SENTENCE,
    normalizeWord: (w) => w.normalize("NFKC").toLowerCase().replace(JA_KANA_KANJI, ""),
    audioSlug: (t) => t.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, ""),
    shardOf: JA_SHARD,
  },
};

/** 口音 id → 系统语音语言标签（us→en-US、uk→en-GB、jp→ja-JP）；旧代码里的 ACCENT_LANG 兼容保留 */
export const ACCENT_LANG: Record<string, string> = Object.fromEntries(
  Object.values(LANGS).flatMap((p) => p.accents.map((a) => [a.id, a.lang] as [string, string])),
);

/** 口音 → 系统语音语言标签（不认识的口音按美音兜底） */
export function accentLang(accent: string | null | undefined): string {
  return (accent && ACCENT_LANG[accent]) || LANGS.en.accents[0].lang;
}

export function normalizeLang(raw?: string | null): LangCode {
  return raw === "ja" ? "ja" : "en";
}

/**
 * 当前学习语言单独记在 localStorage `yz-learning-lang`，作为"本次页面该打开哪个库、用哪套词典"的源。
 * 原先把语言写在 settings 表里（settings.language），但库本身按语言分开，读库前就得知道该开哪个库，
 * 所以以这里为入口；settings.language 由 settings.ts 读取时按它强制覆盖。
 */
export const LANG_STORAGE_KEY = "yz-learning-lang";
export function hasStoredLang(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(LANG_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}
/** 当前保存的语言；没有或值不认识时按英语 */
export function storedLang(): LangCode {
  try {
    if (typeof localStorage !== "undefined") {
      const v = localStorage.getItem(LANG_STORAGE_KEY);
      if (v === "ja" || v === "en") return v;
    }
  } catch {
    // 隐私模式读不到 localStorage 时按英语
  }
  return "en";
}
export function storeLang(code: LangCode): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(LANG_STORAGE_KEY, code);
  } catch {
    // 存不下也不拦着页面继续用（下次打开回到英语）
  }
}

/** 当前学习语言：模块初始化时从 localStorage 读，settings 读取时再同步一次；Node 单测默认英语 */
let active: LangCode = storedLang();

export const getActiveLang = (): LangCode => active;
export const setActiveLang = (code: LangCode): void => {
  active = code;
};
export const activeProfile = (): LangProfile => LANGS[active];
export const profileOf = (lang?: string | null): LangProfile => LANGS[normalizeLang(lang)];

/** 该语言下合法的口音；不属于它的旧值回退到该语言第一个口音 */
export function normalizeAccent(accent: string | null | undefined, lang: LangCode = active): string {
  const p = LANGS[lang];
  return p.accents.some((a) => a.id === accent) ? (accent as string) : p.accents[0].id;
}

/** 当前语言系统语音的语言前缀（en / ja），用于筛 SpeechSynthesisVoice */
export function voiceLangPrefix(lang: LangCode = active): string {
  return LANGS[lang].accents[0].lang.toLowerCase().split("-")[0];
}

export const defaultExamFor = (lang: LangCode = active): ExamId => LANGS[lang].defaultExam;