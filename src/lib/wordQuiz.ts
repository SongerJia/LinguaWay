import { activeProfile } from "./lang";

export interface ExamExample {
  /** 真题原句 */
  s: string;
  /** 整句中文译文 */
  z: string;
  /** 真题试卷简称，如 "2025年6月六级真题(第3套)" */
  p: string;
  /** 该词在句中的原词形态 */
  f: string;
}

const exShardCache = new Map<string, Promise<Record<string, ExamExample>>>();

/** 按首字母分片按需加载真题精选例句（约 35KB gzip/片）；日语暂无真题例句语料 */
export async function getExamExample(word: string): Promise<ExamExample | null> {
  const profile = activeProfile();
  if (!profile.hasExamples) return null;
  const key = word.trim().toLowerCase();
  if (!key) return null;
  const s = profile.shardOf(key);
  let p = exShardCache.get(s);
  if (!p) {
    p = fetch(`${profile.dictBase}/examples/${s}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, ExamExample>>) : {}))
      .catch(() => {
        exShardCache.delete(s);
        return {};
      });
    exShardCache.set(s, p);
  }
  const map = await p;
  return map[key] ?? null;
}
