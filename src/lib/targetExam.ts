import type { ExamId } from "./papers";
import { defaultExamFor, normalizeLang, type LangCode } from "./lang";
import { setSettings, type Settings } from "./settings";

export interface TargetExamMeta {
  id: ExamId;
  /** 这个考种属于哪个学习语言（切换学习语言后只列对应语言的考种） */
  lang: LangCode;
  name: string;
  short: string;
  badge: string;
  desc: string;
  bookId: string;
  hasListening: boolean;
}

export const TARGET_EXAMS: TargetExamMeta[] = [
  {
    id: "cet4",
    lang: "en",
    name: "大学英语四级",
    short: "四级",
    badge: "CET-4",
    desc: "68 套历年原卷 · 47 套听力原声 · 3848 大纲词 · 四级口语",
    bookId: "cet4",
    hasListening: true,
  },
  {
    id: "cet6",
    lang: "en",
    name: "大学英语六级",
    short: "六级",
    badge: "CET-6",
    desc: "68 套历年原卷 · 47 套听力原声 · 5406 大纲词 · 六级口语",
    bookId: "cet6",
    hasListening: true,
  },
  {
    id: "ielts-a",
    lang: "en",
    name: "雅思（A类学术）",
    short: "雅思 A",
    badge: "IELTS A",
    desc: "68 套剑雅全真机考 · 5034 雅思核心词 · 口语模考",
    bookId: "ielts",
    hasListening: true,
  },
  {
    id: "ielts-gt",
    lang: "en",
    name: "雅思（G类培训）",
    short: "雅思 G",
    badge: "IELTS G",
    desc: "56 套剑雅全真机考 · 5034 雅思核心词 · 口语模考",
    bookId: "ielts",
    hasListening: true,
  },
  {
    id: "kaoyan1",
    lang: "en",
    name: "考研英语",
    short: "考研",
    badge: "考研英语",
    desc: "37 套英一/英二历年真题 · 4800 大纲词 · 复试听说问答",
    bookId: "ky",
    hasListening: false,
  },
  {
    id: "jlpt-n5",
    lang: "ja",
    name: "日语能力考 N5",
    short: "N5",
    badge: "JLPT N5",
    desc: "日语能力考 N5（入门）· 可导入自有试卷与词书",
    bookId: "jlpt-n5",
    hasListening: true,
  },
  {
    id: "jlpt-n4",
    lang: "ja",
    name: "日语能力考 N4",
    short: "N4",
    badge: "JLPT N4",
    desc: "日语能力考 N4（基础）· 可导入自有试卷与词书",
    bookId: "jlpt-n4",
    hasListening: true,
  },
  {
    id: "jlpt-n3",
    lang: "ja",
    name: "日语能力考 N3",
    short: "N3",
    badge: "JLPT N3",
    desc: "日语能力考 N3（中级）· 可导入自有试卷与词书",
    bookId: "jlpt-n3",
    hasListening: true,
  },
  {
    id: "jlpt-n2",
    lang: "ja",
    name: "日语能力考 N2",
    short: "N2",
    badge: "JLPT N2",
    desc: "日语能力考 N2（中高级）· 可导入自有试卷与词书",
    bookId: "jlpt-n2",
    hasListening: true,
  },
  {
    id: "jlpt-n1",
    lang: "ja",
    name: "日语能力考 N1",
    short: "N1",
    badge: "JLPT N1",
    desc: "日语能力考 N1（高级）· 可导入自有试卷与词书",
    bookId: "jlpt-n1",
    hasListening: true,
  },
];

export const TARGET_EXAM_MAP: Record<string, TargetExamMeta> = Object.fromEntries(
  TARGET_EXAMS.map((t) => [t.id, t]),
);

/** 某个学习语言下的备考目标列表（设置页 / 目标选择弹窗用） */
export function targetExamsFor(lang?: string | null): TargetExamMeta[] {
  const code = normalizeLang(lang);
  return TARGET_EXAMS.filter((t) => t.lang === code);
}

export function normalizeTargetExam(raw?: string | null): ExamId {
  if (raw === "kaoyan2") return "kaoyan1";
  if (raw && raw in TARGET_EXAM_MAP) return raw as ExamId;
  // 没设过目标时按当前学习语言给默认考种（英语 cet6，日语 jlpt-n3）
  return defaultExamFor();
}

export function inferExamFromName(examName?: string | null): ExamId | null {
  const s = (examName ?? "").trim();
  if (!s) return null;
  // 日语能力考：JLPT N1…N5（也认「日语能力考N2」这类写法）
  if (/jlpt|日语能力|日本語能力/i.test(s)) {
    const m = s.match(/N\s*([1-5])/i);
    return (m ? `jlpt-n${m[1]}` : "jlpt-n3") as ExamId;
  }
  if (/六级|cet-?6/i.test(s)) return "cet6";
  if (/四级|cet-?4/i.test(s)) return "cet4";
  if (/G类|培训类|ielts-?gt/i.test(s)) return "ielts-gt";
  if (/雅思|A类|ielts/i.test(s)) return "ielts-a";
  if (/考研|英语[一二12]|kaoyan/i.test(s)) return "kaoyan1";
  return null;
}

export function resolveTargetExam(
  settings: Pick<Settings, "targetExam" | "examName" | "lastExam">,
): ExamId {
  if (settings.targetExam) return normalizeTargetExam(settings.targetExam);
  const fromName = inferExamFromName(settings.examName);
  if (fromName) return fromName;
  if (settings.lastExam) return normalizeTargetExam(settings.lastExam);
  return defaultExamFor();
}

export function getTargetMeta(exam?: string | null): TargetExamMeta {
  return TARGET_EXAM_MAP[normalizeTargetExam(exam)] ?? TARGET_EXAMS[1];
}

export async function applyTargetExam(
  exam: ExamId,
  opts?: { examDate?: string | null; syncBook?: boolean },
): Promise<void> {
  const norm = normalizeTargetExam(exam);
  const meta = getTargetMeta(norm);
  const patch: Partial<Settings> = {
    targetExam: norm,
    lastExam: norm,
    examName: meta.name,
  };
  if (opts?.examDate !== undefined) {
    patch.examDate = opts.examDate;
  }
  if (opts?.syncBook !== false) {
    patch.activeBook = meta.bookId;
  }
  await setSettings(patch);
}