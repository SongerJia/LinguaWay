import { useMemo } from "react";
import { db } from "./db";
import { useCachedLiveQuery } from "./live";
import { normalizeAccent, setActiveLang, storedLang, type LangCode } from "./lang";
import type { ExamId } from "./papers";
import type { PenNib } from "./marks";
import type { ShutterDay } from "@/review/shutter";

export interface Settings {
  language: LangCode; // 当前学习语言：en 英语 / ja 日语（切换后重载页面）
  activeBook: string | null; // 当前词书 id
  dailyNew: number; // 每天新词数
  dailyPasses: number; // 每天背几轮：第一轮正式复习（FSRS 评分），之后每轮把今天的词快速过一遍
  autoSpeak: boolean; // 查词和背词时自动发音
  voiceURI: string | null; // 发音人（系统语音；口音和 accent 一致时才用，不一致按 accent 重新选）
  accent: string; // 发音口音 id：英语 us / uk，日语 jp（见 LangProfile.accents）
  showVocabMarks: boolean; // 试卷里标出生词本里的词
  readerFontSize: number; // 试卷正文字号（px）
  targetExam: ExamId | null; // 全局唯一备考目标
  examName: string; // 目标考试
  examDate: string | null; // 考试日期 YYYY-MM-DD
  examMode: "exam" | "free"; // 整套卷默认的做题方式：全真模拟 / 普通做题
  practiceMode: "exam" | "practice"; // 专项训练默认：考试（交卷才判） / 练习（选完即判）
  masteryBackfilled: boolean; // 旧的交卷记录已经补录进错题本
  badExplanations: string[]; // 用户标了"解析有问题"的题：`${paperId}#${questionId}`
  penPresets: PenPreset[]; // 手写笔的 3 个预设槽（长按保存）
  twoUpPages: boolean;
  pinToolbar: boolean; // 矮屏（平板横屏）做题页的工具栏固定显示，往下滑也不收起 // 做题页双页视图（横屏、页面够窄时才生效）
  reviewMode: ReviewMode; // 背单词怎么考：认读 / 拼写 / 听写
  memoryMethod: MemoryMethod; // 单词秘境的记忆法：传统闪卡 / 瞬猜词尺
  shutterDailyNew: number; // 瞬猜词尺每天新词数（开始用的前 3 天最多 60）
  shutterSince: string | null; // 第一次用瞬猜词尺的日期 YYYY-MM-DD
  shutterTipSeen: boolean; // 看过瞬猜词尺的手势说明
  shutterPasses: number; // 瞬猜词尺每天看几遍
  shutterToday: ShutterDay | null; // 瞬猜词尺今天的词单和进度（中途退出下次接着看）
  lastExam: string | null; // 真题、专项页上次选的考试（ExamId）；首页推荐和倒计时默认跟它
  focusBand: FocusBand | null; // 本周重点：词书里的一个词频段，每日新词先从这里出
  // 雅思机考与沉浸式防污染设置（全真模考开考后强制全锁死；下面开关仅控制单项练习和交卷后的复盘）
  ieltsCandidateName: string;       // 机考顶栏显示的考生名（默认 Test taker ID）
  ieltsPracticeLookup: boolean;     // 雅思练习模式作答中允许点词查词（默认关闭，保护沉浸感）
  ieltsPracticeVocabMarks: boolean; // 雅思练习模式作答中标出生词下划线（默认关闭）
  ieltsReviewLookup: boolean;       // 雅思交卷复盘时允许点词查词并加入生词本（默认开启）
  ieltsReviewVocabMarks: boolean;   // 雅思交卷复盘时标出生词下划线（默认关闭）
  ieltsReviewAgent: boolean;        // 雅思交卷复盘时显示 AI 助教入口（默认关闭，按需开启）
  // Git 云备份（安装版）：把学习数据推到用户自己的 Git 仓库；仓库地址/令牌/口令在 Rust 侧与系统凭据管理器里
  gitBackupEnabled: boolean; // 启用 Git 备份
  gitBackupRemind: boolean; // 退出时若还有未同步改动就提醒
  gitBackupIntervalMin: number; // 自动同步间隔（分钟，0 = 关；断电/崩溃兜底）
  gitBackupEncrypt: boolean; // 备份内容用口令加密（yzenc:v1）
}

export interface PenPreset {
  color: string;
  size: number;
  nib?: PenNib;
}

export type ReviewMode = "recognize" | "spell" | "dictation";
export type MemoryMethod = "flash" | "shutter";

export interface FocusBand {
  bookId: string;
  band: number; // FREQ_BANDS 里的序号
  since: number; // 设定的时间，7 天后失效
}

export const DEFAULT_SETTINGS: Settings = {
  language: "en",
  activeBook: null,
  dailyNew: 20,
  dailyPasses: 3,
  autoSpeak: true,
  voiceURI: null,
  accent: "us",
  showVocabMarks: true,
  readerFontSize: 18,
  targetExam: null,
  examName: "",
  examDate: null,
  examMode: "free",
  practiceMode: "exam",
  masteryBackfilled: false,
  badExplanations: [],
  penPresets: [
    { color: "red", size: 1.1 },
    { color: "blue", size: 1.8 },
    { color: "ink", size: 1.8 },
  ],
  twoUpPages: false,
  pinToolbar: false,
  reviewMode: "recognize",
  memoryMethod: "flash",
  shutterDailyNew: 100,
  shutterSince: null,
  shutterTipSeen: false,
  shutterPasses: 3,
  shutterToday: null,
  focusBand: null,
  lastExam: "cet6",
  ieltsCandidateName: "",
  ieltsPracticeLookup: false,
  ieltsPracticeVocabMarks: false,
  ieltsReviewLookup: true,
  ieltsReviewVocabMarks: false,
  ieltsReviewAgent: false,
  gitBackupEnabled: false,
  gitBackupRemind: true,
  gitBackupIntervalMin: 10,
  gitBackupEncrypt: false,
};

export const settingsRows = () => db.settings.toArray();

/** 当前库属于 localStorage 里记的语言；settings.language / 口音按它校正，避免日语库里留着英语默认值 */
function applyActiveLang(s: Settings): Settings {
  const lang = storedLang();
  setActiveLang(lang);
  s.language = lang;
  s.accent = normalizeAccent(s.accent, lang);
  return s;
}

export function useSettings(): Settings {
  const rows = useCachedLiveQuery("settings", settingsRows);
  return useMemo(() => {
    const s = { ...DEFAULT_SETTINGS };
    for (const r of rows ?? []) (s as Record<string, unknown>)[r.key] = r.value;
    if ((s.reviewMode as string) === "quiz") s.reviewMode = "recognize";
    // 同步模块级“当前学习语言”：句键、切词、slug 等同步函数靠它分派
    return applyActiveLang(s);
  }, [rows]);
}

export function useSettingsReady(): boolean {
  return useCachedLiveQuery("settings", settingsRows) !== undefined;
}

export async function getSettings(): Promise<Settings> {
  const s = { ...DEFAULT_SETTINGS };
  for (const r of await db.settings.toArray()) (s as Record<string, unknown>)[r.key] = r.value;
  if ((s.reviewMode as string) === "quiz") s.reviewMode = "recognize";
  return applyActiveLang(s);
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  return db.settings.put({ key, value });
}

export function setSettings(patch: Partial<Settings>) {
  const entries = (Object.entries(patch) as [keyof Settings, Settings[keyof Settings]][]).filter(
    ([, v]) => v !== undefined,
  );
  return db.transaction("rw", db.settings, async () => {
    await db.settings.bulkPut(entries.map(([key, value]) => ({ key, value })));
  });
}
