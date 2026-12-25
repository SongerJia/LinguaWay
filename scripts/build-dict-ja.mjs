// 从 Tomoshi Dictionary Open Data（CC BY-SA 4.0，https://github.com/tomoshi-app/tomoshi-dict-data）生成日语词典数据：
//   public/dict/ja/shards/<分片>.json  查词分片：{ 小写词: Entry }（分片规则与 src/lib/lang.ts 的 JA_SHARD 对齐）
//   public/dict/ja/lemma.json          表层词形 → 主写法（假名读音、异体写法都指向主写法）
//   public/dict/ja/core.json           常用词核心释义 { 词: { m } }（查词卡「常见核心释义」用）
//   public/dict/ja/books/jlpt-n*.json  JLPT N5–N1 词表：Entry[]
//   public/dict/ja/meta.json           统计信息
//
// 数据来源与许可：
//   写法・假名・词性・英文释义来自 JMdict © EDRDG（CC BY-SA 4.0）；
//   简体中文释义来自 Tomoshi（Y1Z，基于 JMdict 衍生，CC BY-SA 4.0）；
//   词频 rank 来自 Tomoshi 根据 JMdict 优先标记的排序；JLPT 等级来自 Jonathan Waller 的社区资料（yomitan-jlpt-vocab 整理）。
//
// 用法：把 tomoshi-dict-open.db.zst（或解压后的 .db）放到 data/raw/tomoshi/，再运行 npm run build:dict:ja
// 需要 Node 22.15+（zstd 解压与 node:sqlite 都是 Node 内置，零第三方依赖）。
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rawDir = path.join(root, "data/raw/tomoshi");
const dbPath = path.join(rawDir, "tomoshi-dict-open.db");
const zstPath = `${dbPath}.zst`;
const out = path.join(root, "public/dict/ja");

// ---------- 1. 解压（只有 .zst 时） ----------
if (!existsSync(dbPath)) {
  if (!existsSync(zstPath)) {
    console.error("找不到 data/raw/tomoshi/tomoshi-dict-open.db(.zst)。先从 https://github.com/tomoshi-app/tomoshi-dict-data/releases 下载 release 资产放进去");
    process.exit(1);
  }
  console.log("解压 zstd →", dbPath);
  await pipeline(createReadStream(zstPath), zlib.createZstdDecompress(), createWriteStream(dbPath));
}

const d = new DatabaseSync(dbPath, { readOnly: true });

// 词频 rank（1 = 最高频；只有 3 万常用词有）
const rank = new Map();
for (const r of d.prepare("SELECT entry_id, rank FROM freq_rank").all()) rank.set(String(r.entry_id), Number(r.rank));
// JLPT 等级（社区资料，7,777 词）
const jlpt = new Map();
for (const r of d.prepare("SELECT entry_id, level FROM vocab_jlpt").all()) jlpt.set(String(r.entry_id), String(r.level));

/** 分片：与 src/lib/lang.ts 的 JA_SHARD 同一公式（按首字符码位每 512 一桶） */
const jaShard = (word) => `ja-${Math.floor((word.codePointAt(0) ?? 0) / 512).toString(16).padStart(2, "0")}`;

/** 主写法：优先有 priority 的、非 search-only 的汉字写法；没有汉字就用假名。主读音同理 */
function pickMain(data) {
  const kanji = data.kanji ?? [];
  const kana = data.kana ?? [];
  const usable = kanji.filter((k) => !(k.info ?? []).includes("search-only kanji form"));
  const wordObj = usable.find((k) => (k.priority ?? []).length) ?? usable[0] ?? null;
  const word = wordObj?.text ?? kana[0]?.text;
  if (!word) return null;
  // 假名读音要适用于这个写法（restricted_to 限定了它只对应哪些汉字写法）
  const kanaOK = kana.filter((k) => !(k.restricted_to?.length) || k.restricted_to.includes(word));
  const reading = (kanaOK.find((k) => (k.priority ?? []).length) ?? kanaOK[0] ?? kana[0])?.text ?? word;
  return { word, reading };
}

/** 中文释义：每个义项取 lang === "zho" 的 gloss，一行一个义项（最多 6 行） */
function zhText(data) {
  const lines = [];
  for (const s of data.senses ?? []) {
    const z = (s.glosses ?? [])
      .filter((g) => g.lang === "zho")
      .map((g) => (g.text ?? "").trim())
      .filter(Boolean);
    if (z.length) lines.push(z.join("；"));
    if (lines.length >= 6) break;
  }
  return lines.join("\n");
}

// ---------- 2. 逐条构造词条 ----------
// 同一个写法（主写法）可能对应多条 JMdict 词条（同形异义词）：用常见度 + 词频 rank 挑一条
const bestByKey = new Map(); // key(小写主写法) -> { entry, score }
const idToKey = new Map(); // entry_id -> key（有中文释义的才收）
const idScore = new Map(); // entry_id -> score（给 forms 表挑归属用）
const jlptEntries = new Map(); // entry_id -> entry（词书用）

const stmt = d.prepare("SELECT id, is_common, data FROM entries");
for (const row of stmt.iterate()) {
  const id = String(row.id);
  let data;
  try {
    data = JSON.parse(row.data);
  } catch {
    continue;
  }
  const main = pickMain(data);
  if (!main) continue;
  const t = zhText(data);
  if (!t) continue; // 没有中文释义的不收（词典以中文学习者为主）
  const key = main.word.toLowerCase();
  const lvl = jlpt.get(id);
  const r = rank.get(id);
  // 常见度优先，其次词频 rank（没有 rank 的排后面）
  const score = (row.is_common ? 0 : 1e6) + (r ?? 1e7);

  const entry = { w: main.word, p: main.reading, t };
  if (lvl) entry.tags = [`jlpt-${lvl.toLowerCase()}`];
  if (r) entry.f = r;

  idToKey.set(id, key);
  idScore.set(id, score);
  if (lvl) jlptEntries.set(id, entry);

  const prev = bestByKey.get(key);
  if (!prev || score < prev.score) bestByKey.set(key, { entry, score });
}

// ---------- 3. 表层词形 → 主写法（lemma 表） ----------
// forms 表覆盖所有写法（异体汉字、假名读音）。同形多词条时挑常见度最高的那条。
const formBest = new Map(); // 小写表层形 -> { key, score }
for (const f of d.prepare("SELECT text, entry_id FROM forms").iterate()) {
  const text = String(f.text ?? "").toLowerCase();
  if (!text) continue;
  const id = String(f.entry_id);
  const key = idToKey.get(id);
  if (!key) continue;
  const score = idScore.get(id) ?? 1e9;
  const prev = formBest.get(text);
  if (!prev || score < prev.score) formBest.set(text, { key, score });
}
const lemma = {};
for (const [text, { key }] of formBest) {
  if (text === key) continue; // 本身就是一个主写法：不写进 lemma
  if (bestByKey.has(text)) continue; // 它自己是另一个词条的主写法：不覆盖
  lemma[text] = key;
}

d.close();

// ---------- 4. 落盘 ----------
await rm(path.join(out, "shards"), { recursive: true, force: true });
await rm(path.join(out, "books"), { recursive: true, force: true });
await mkdir(path.join(out, "shards"), { recursive: true });
await mkdir(path.join(out, "books"), { recursive: true });

const buckets = new Map(); // shard -> { key: entry }
for (const [key, { entry }] of bestByKey) {
  const s = jaShard(key);
  let b = buckets.get(s);
  if (!b) buckets.set(s, (b = {}));
  b[key] = entry;
}
const shardSizes = [];
for (const [s, data] of buckets) {
  const json = JSON.stringify(data);
  shardSizes.push(`${s}=${(json.length / 1024).toFixed(0)}KB`);
  await writeFile(path.join(out, "shards", `${s}.json`), json);
}
await writeFile(path.join(out, "lemma.json"), JSON.stringify(lemma));

// core：有词频 rank 的常用词（3 万）取第一行中文释义
const core = {};
for (const [key, { entry }] of bestByKey) {
  if (!entry.f) continue;
  core[key] = { m: entry.t.split("\n")[0] };
}
await writeFile(path.join(out, "core.json"), JSON.stringify(core));

const BOOKS = [
  { id: "jlpt-n5", name: "JLPT N5 词表", level: "N5" },
  { id: "jlpt-n4", name: "JLPT N4 词表", level: "N4" },
  { id: "jlpt-n3", name: "JLPT N3 词表", level: "N3" },
  { id: "jlpt-n2", name: "JLPT N2 词表", level: "N2" },
  { id: "jlpt-n1", name: "JLPT N1 词表", level: "N1" },
];
const bookMeta = [];
for (const b of BOOKS) {
  const tag = `jlpt-${b.level.toLowerCase()}`;
  const list = [...bestByKey.values()]
    .map((x) => x.entry)
    .filter((e) => e.tags?.includes(tag))
    .sort((a, z) => (a.f || 1e9) - (z.f || 1e9));
  await writeFile(path.join(out, "books", `${b.id}.json`), JSON.stringify(list));
  bookMeta.push({ id: b.id, name: b.name, count: list.length });
}

const meta = {
  source:
    "Tomoshi Dictionary Open Data v2026-11-16 (CC BY-SA 4.0) https://github.com/tomoshi-app/tomoshi-dict-data；JMdict © EDRDG；JLPT 分级来自 Jonathan Waller / yomitan-jlpt-vocab",
  builtAt: new Date().toISOString(),
  entries: bestByKey.size,
  lemmas: Object.keys(lemma).length,
  books: bookMeta,
};
await writeFile(path.join(out, "meta.json"), JSON.stringify(meta, null, 2));

console.log(`保留 ${bestByKey.size} 条，lemma ${meta.lemmas} 条，分片 ${buckets.size} 个`);
console.log("分片大小：", shardSizes.join(" "));
console.log("词书：", bookMeta.map((b) => `${b.name} ${b.count}`).join("，"));
console.log("core：", Object.keys(core).length, "条；jlpt 词条：", jlptEntries.size);