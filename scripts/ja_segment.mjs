// 日语分词：stdin 读 JSON 字符串数组，用 Intl.Segmenter 切词，stdout 输出每个字符串的词跨度（码点下标）。
// 和前端 src/lib/tokenize.ts 的日语分支用的是同一套 ICU 分词，卷面词框与点词分词保持一致。
//
// 加上 --dict <public/dict/ja> 时做「词典感知的合并」：ICU 会把 持って 切成 持っ/て、把 出かけた 切成 出/かけ/た，
// 这样点「持っ」查不到词。合并时从最长跨度往回试：直接是词典词条、或经 jaInflect 去活用能回到词典词条的，就合并成一个词。
// （词典没构建时自动退回纯 ICU 分词，不报错。）
//
// 用法（由 scripts/pdf_words_ja.py 调用）：
//   node scripts/ja_segment.mjs [--dict public/dict/ja] < lines.json > spans.json
// 输入：["今日はいい天気ですね。", ...]
// 输出：[[[0,2],[2,3],...], ...]   每项 = [start, end]，都是「码点」下标（不是 UTF-16）。
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { jaDeinflect } from "../src/lib/jaInflect.ts";

const args = process.argv.slice(2);
const dictIdx = args.indexOf("--dict");
const dictDir = dictIdx >= 0 ? args[dictIdx + 1] : null;

const lines = JSON.parse(readFileSync(0, "utf8"));
if (!Array.isArray(lines)) throw new Error("ja_segment: 输入必须是字符串数组");
const seg = new Intl.Segmenter("ja", { granularity: "word" });

// ---------- 词典（可选） ----------
let lemmaMap = null;
let metaOk = false;
const shardCache = new Map();
if (dictDir && existsSync(path.join(dictDir, "meta.json"))) {
  try {
    lemmaMap = JSON.parse(readFileSync(path.join(dictDir, "lemma.json"), "utf8"));
    metaOk = true;
  } catch {
    metaOk = false;
  }
}
const shardOf = (w) => `ja-${Math.floor((w.codePointAt(0) ?? 0) / 512).toString(16).padStart(2, "0")}`;
function inShard(w) {
  const name = shardOf(w);
  if (!shardCache.has(name)) {
    let m = null;
    try {
      m = JSON.parse(readFileSync(path.join(dictDir, "shards", `${name}.json`), "utf8"));
    } catch {
      /* 该分片不存在（生僻字） */
    }
    shardCache.set(name, m);
  }
  return !!shardCache.get(name)?.[w];
}
const direct = (w) => !!(lemmaMap?.[w] ?? inShard(w));
// 靠去活用合并的跨度必须以活用词尾收尾：否则「天気 + です」也会被并成「天気です」（点词框太大、查不到天気）。
// 直接是词条的多词合并（如复合词）不受这条限制。
const INFLECT_END =
  /(て|で|た|だ|ない|なかった|なくて|ないで|なければ|ます|ました|ません|ませんでした|ましょう|まして|ば|れば|う|よう|れる|られる|せる|させる|たい|たかった|たくない|ながら|やすい|にくい|すぎる|なさい|ちゃう|ちゃった|ちゃって|じゃう|じゃった|じゃって|ください|んです|のだ)$/u;
/** 直接是词条，或（以活用词尾收尾且）去活用后能回到词条 */
function known(span) {
  const w = span.normalize("NFKC").toLowerCase();
  if (direct(w)) return true;
  if (!INFLECT_END.test(w)) return false;
  for (const c of jaDeinflect(w)) if (direct(c.form)) return true;
  return false;
}

const WORDLIKE = /[\p{L}\p{N}]/u;

function segmentText(text) {
  const cps = Array.from(text);
  // Intl.Segmenter 的 index 是 UTF-16 下标；日文里偶尔有增补汉字（如 𠮷），先建 UTF-16 → 码点的映射
  const u16 = [0];
  for (const c of cps) u16.push(u16[u16.length - 1] + c.length);
  const cp = (i) => {
    let lo = 0;
    let hi = u16.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (u16[mid] < i) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const tokens = [];
  for (const part of seg.segment(text)) {
    const start = cp(part.index);
    const end = cp(part.index + part.segment.length);
    if (end > start) tokens.push({ start, end, word: !!part.isWordLike });
  }
  return { cps, tokens };
}

function plainSpans(text) {
  return segmentText(text).tokens.map((t) => [t.start, t.end]);
}

function mergedSpans(text) {
  const { cps, tokens } = segmentText(text);
  const slice = (a, b) => cps.slice(a, b).join("");
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    let end = i + 1;
    // 最多往前看 6 个 ICU 词，且跨度不超过 12 个字符
    for (let j = Math.min(tokens.length, i + 6); j > i + 1; j--) {
      const a = tokens[i].start;
      const b = tokens[j - 1].end;
      if (b - a > 12) continue;
      const span = slice(a, b);
      if (!WORDLIKE.test(span) || /\s/.test(span)) continue;
      if (known(span)) {
        end = j;
        break;
      }
    }
    out.push([tokens[i].start, tokens[end - 1].end]);
    i = end;
  }
  return out;
}

const out = lines.map((s) => {
  const text = String(s ?? "");
  if (!text) return [];
  return metaOk ? mergedSpans(text) : plainSpans(text);
});
process.stdout.write(JSON.stringify(out));