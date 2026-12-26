import { clearStudioData, readStudioProgressRaw, writeStudioProgressRaw, type StudioProgress } from "@/studio/storage";
import { db } from "./db";
import { getActiveLang, LANGS } from "./lang";
import { savePreviewModel } from "./preview";

const TABLES = [
  "vocab",
  "cards",
  "logs",
  "attempts",
  "days",
  "settings",
  "marks",
  "mastery",
  "memory",
  "chats",
  "methods",
  "aiSyntax",
  "ieltsAttempts",
  "ieltsMastery",
  "ieltsSpeaking",
] as const;

/** 所有学习数据导出成一个 JSON，换设备或清缓存前用来备份（含听力/口语文字进度，不含二进制录音） */
export async function exportBackup() {
  const tables: Record<string, unknown[]> = {};
  for (const t of TABLES) tables[t] = await db.table(t).toArray();
  return {
    app: "yingyu-zhidao",
    version: 2,
    language: getActiveLang(),
    exportedAt: new Date().toISOString(),
    tables,
    studioProgress: readStudioProgressRaw(),
  };
}

export async function importBackup(json: unknown) {
  const data = json as {
    app?: string;
    language?: string;
    tables?: Record<string, unknown[]>;
    studioProgress?: Partial<StudioProgress>;
  };
  if (data?.app !== "yingyu-zhidao" || !data.tables) throw new Error("这不是LinguaWay的备份文件");
  // 每种语言有独立的本地库：旧备份没有 language 字段，按英语处理
  const backupLang = data.language === "ja" ? "ja" : "en";
  const currentLang = getActiveLang();
  if (backupLang !== currentLang) {
    throw new Error(
      `这是${LANGS[backupLang].name}的备份，当前学习语言是${LANGS[currentLang].name}。请先在设置里切换到${LANGS[backupLang].name}再导入。`,
    );
  }
  await db.transaction("rw", TABLES.map((t) => db.table(t)), async () => {
    for (const t of TABLES) {
      await db.table(t).clear();
      const rows = data.tables![t];
      if (Array.isArray(rows) && rows.length) await db.table(t).bulkPut(rows);
    }
  });
  if (data.studioProgress !== undefined) {
    writeStudioProgressRaw(data.studioProgress);
  }
}

export async function clearAll() {
  savePreviewModel(null);
  await db.transaction("rw", [...TABLES.map((t) => db.table(t)), db.ieltsRecordings], async () => {
    for (const t of TABLES) await db.table(t).clear();
    await db.ieltsRecordings.clear();
  });
  await clearStudioData();
}
