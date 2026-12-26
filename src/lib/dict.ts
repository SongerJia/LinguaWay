import { glossCached } from "./contextSense";
import { jaDeinflect } from "./jaInflect";
import { loadCustomEntries, listCustomBooks, readCustomBook } from "./customBooks";
import { activeProfile } from "./lang";
import { db } from "./db";
import { pickSense } from "./senseMatch";
import { findGloss, findTrans, loadGloss, loadTrans } from "./trans";
import { parseJsonText } from "./paperIndexParse";

/** 词典条目，字段名和 scripts/build-dict.mjs 输出的一致 */
export interface DictEntry {
  w: string;
  p?: string; // 音标
  t: string; // 中文释义，多行
  /** 真题语境与高频常见释义（优先排入生词本原句语境义，其次全站真题统计高频语境义） */
  k?: string;
  /** 学习者在卷面查词时翻译记下的本句语境释义（如 "n. 实验对象"） */
  ctx?: string;
  /** 在本站多少套真题中真实出现过 */
  n?: number;
  tags?: string[];
  c?: number; // 柯林斯星级
  o?: 1; // 牛津核心词
  f?: number; // 词频排名
  x?: string; // 词形变化，如 p:went/d:gone/i:going/3:goes
  /** 自定义词书扩展：例句（含原文与中文） */
  ex?: { s: string; zh?: string }[];
  /** 自定义词书扩展：语法 / 用法说明 */
  gram?: string;
  /** 自定义词书扩展：近义词 */
  syn?: string[];
  /** 自定义词书扩展：反义词 */
  ant?: string[];
  /** 自定义词书扩展：个人备注 */
  note?: string;
}

export interface CoreMeaningItem {
  m: string;
  n?: number;
}

export interface LookupResult {
  query: string; // 原文里的写法
  lemma: string; // 还原后的原形
  entry: DictEntry;
  form?: string; // 变形说明，如 "复数"、"英式拼写"
  /** 连字符复合词整体查不到时，各部分分别的结果（gallery-going → gallery、going）；entry/lemma 是第一个部分的，老的调用方照旧能用 */
  parts?: LookupResult[];
}

/** 当前语言的词典数据是否缺失（meta.json 取不到，如日语词典还没构建）：给界面做「请先构建词典」的提示用 */
let dictMissing = false;
export const isDictMissing = () => dictMissing;

const shardCache = new Map<string, Promise<Record<string, DictEntry>>>();
let lemmaPromise: Promise<Record<string, string>> | null = null;

// 后台预取（warmDict）正在取的文件：点词时先等它取完再从缓存读，不重复下载
const warming = new Map<string, Promise<unknown>>();

/** 取词典类文件：后台正在预取同一个文件就先等它 */
export async function fetchDict(url: string, init?: RequestInit) {
  await warming.get(url)?.catch(() => {});
  return fetch(url, init);
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetchDict(url);
  if (!res.ok) throw new Error(`加载 ${url} 失败：${res.status}`);
  const data = parseJsonText<T>(await res.text());
  if (data === null) throw new Error(`加载 ${url} 失败：不是有效的 JSON`);
  return data;
}

function shardOf(word: string) {
  // 分片规则按当前语言（英语 a–z / _，日语按首字符码位分桶）
  return activeProfile().shardOf(word);
}

function loadShard(s: string) {
  let p = shardCache.get(s);
  if (!p) {
    p = getJson<Record<string, DictEntry>>(`${activeProfile().dictBase}/shards/${s}.json`);
    p.catch(() => shardCache.delete(s));
    shardCache.set(s, p);
  }
  return p;
}

/** 当前语言的核心释义文件地址（英语沿用仓库根的 /dict-core.json；日语等放 <dictBase>/core.json） */
export function coreDictUrl(): string {
  return `${activeProfile().coreDictUrl}?v=20261204d`;
}

let corePromise: Promise<Record<string, CoreMeaningItem>> | null = null;
export function loadCore(): Promise<Record<string, CoreMeaningItem>> {
  if (!corePromise) {
    const profile = activeProfile();
    corePromise = getJson<Record<string, CoreMeaningItem>>(coreDictUrl())
      .catch(() => getJson<Record<string, CoreMeaningItem>>(`${profile.dictBase}/core.json?v=20261204d`))
      .catch(() => {
        corePromise = null;
        return {};
      });
  }
  return corePromise;
}

export function loadLemma() {
  if (!lemmaPromise) {
    lemmaPromise = getJson<Record<string, string>>(`${activeProfile().dictBase}/lemma.json`);
    lemmaPromise.catch(() => (lemmaPromise = null));
  }
  return lemmaPromise;
}

function mergeContextualMeanings(savedSenses: string[], coreStr?: string): string | undefined {
  const cleanBody = (s: string) => s.replace(/^[a-z.&/]+\s*/i, "").replace(/[^\u4e00-\u9fff]/g, "");
  const out: string[] = [];
  const seenBodies: string[] = [];
  for (const s of savedSenses) {
    const t = s.trim();
    const b = cleanBody(t);
    if (!t || !b) continue;
    if (seenBodies.some((x) => x === b || x.includes(b) || b.includes(x))) continue;
    out.push(t);
    seenBodies.push(b);
    if (out.length >= 2) break;
  }
  if (coreStr) {
    for (const seg of coreStr.split(/[；;\n]\s*/)) {
      const t = seg.trim();
      if (!t) continue;
      const m = t.match(/^([a-z.&/]+\s*)(.+)$/i);
      const pos = m ? m[1] : "";
      const rest = m ? m[2] : t;
      const keptParts = rest
        .split(/[,，、]\s*/)
        .map((p) => p.trim())
        .filter((p) => {
          const b = cleanBody(p);
          return b && !seenBodies.some((x) => x === b || x.includes(b) || b.includes(x));
        });
      if (keptParts.length) {
        out.push(`${pos}${keptParts.join("，")}`.trim());
        for (const p of keptParts) seenBodies.push(cleanBody(p));
      }
      if (out.length >= 3) break;
    }
  }
  return out.length ? out.join("；") : undefined;
}

/** 词典原始释义兜底精简：过滤计算机/医学/人名等冷门杂项，每行只留前 2-3 个最常见义 */
function conciseDictFallback(t: string, maxLines = 2): string[] {
  return t
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^\[(?:计|化|医|机|电|法|经|建|生)\]/.test(l) && !/人名|姓氏|地名/.test(l))
    .slice(0, maxLines)
    .map((l) => {
      const clean = l.replace(/\[[^\]]+\]/g, "").replace(/[（(][^）)]{6,}[）)]/g, "").trim();
      const m = clean.match(/^([a-z.&/]+\s*)(.+)$/i);
      const pos = m ? m[1] : "";
      const body = (m ? m[2] : clean)
        .split(/[,，;；、]\s*/)
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join("，");
      return body ? `${pos}${body}` : "";
    })
    .filter(Boolean);
}

export async function getEntry(word: string): Promise<DictEntry | undefined> {
  const key = word.toLowerCase();
  // 自定义词书里的同名词条优先：用来补全内置词典缺失/不完整的释义或附加例句、语法、近义词
  const custom = (await loadCustomEntries()).get(key);
  const [shard, coreMap, v] = await Promise.all([loadShard(shardOf(key)), loadCore(), db.vocab.get(key)]);
  const rawBase = shard[key] ?? v?.gloss;
  const core = coreMap[key];
  if (custom) {
    const baseLines = translationLines({ w: custom.w, t: custom.t }).map((l) => l.trim());
    const extra = rawBase ? translationLines(rawBase).map((l) => l.trim()).filter((l) => !baseLines.includes(l)) : [];
    const merged: DictEntry = { ...custom, t: [...baseLines, ...extra].join("\n") };
    if (merged.k || merged.n || merged.ctx) return merged;
    return { ...merged, ...(core?.m ? { k: core.m, n: core.n } : {}) };
  }
  const savedSenses: string[] = [];
  if (v?.sources.length) {
    for (const s of v.sources) {
      const direct = s.sense?.trim();
      if (direct) {
        savedSenses.push(direct);
        continue;
      }
      if (!s.sentence) continue;
      const aiHit = glossCached(key, s.sentence);
      if (aiHit?.text) {
        savedSenses.push(aiHit.pos ? `${aiHit.pos} ${aiHit.text}` : aiHit.text);
        continue;
      }
      if (s.paperId) {
        const gf = await loadGloss(s.paperId);
        const gHit = findGloss(gf, s.sentence, key);
        if (gHit) {
          savedSenses.push(gHit);
          continue;
        }
        if (rawBase) {
          const zh = s.zh || findTrans(await loadTrans(s.paperId), s.sentence);
          const m = zh ? pickSense(translationLines(rawBase), zh) : null;
          if (m?.text) savedSenses.push(m.pos ? `${m.pos} ${m.text}` : m.text);
        }
      }
    }
  }
  if (v?.gloss?.t && shard[key] && v.gloss.t !== shard[key].t) {
    const firstGlossLine = v.gloss.t.split("\n")[0]?.trim();
    if (firstGlossLine && firstGlossLine.length <= 36) savedSenses.push(firstGlossLine);
  }
  const uniqSaved = [...new Set(savedSenses.map((s) => s.trim()).filter(Boolean))];
  const own = v?.meaning?.trim();
  if (!rawBase && !own && !core && !uniqSaved.length) return undefined;
  const mergedK = mergeContextualMeanings(uniqSaved, core?.m);
  const ctxStr = uniqSaved.length ? uniqSaved.slice(0, 2).join("；") : undefined;
  const base: DictEntry = {
    ...(rawBase ?? { w: v?.word ?? word, t: own ?? mergedK ?? "" }),
    ...(mergedK ? { k: mergedK } : {}),
    ...(ctxStr ? { ctx: ctxStr } : {}),
    ...(core?.n ? { n: core.n } : {}),
  };
  if (!own) return base;
  const mine = own.split("\n").map((l) => l.trim()).filter(Boolean);
  const rest = rawBase ? translationLines(rawBase).filter((l) => !mine.includes(l)) : [];
  return { ...base, k: mine.join("；"), t: [...mine, ...rest].join("\n") };
}

const FORM_NAMES: Record<string, string> = {
  p: "过去式",
  d: "过去分词",
  i: "现在分词",
  "3": "第三人称单数",
  r: "比较级",
  t: "最高级",
  s: "复数",
};

/** 根据原形的 exchange 字段说明 query 是哪种变形 */
export function describeForm(query: string, entry: DictEntry): string | undefined {
  if (!entry.x || query === entry.w.toLowerCase()) return undefined;
  const names = entry.x
    .split("/")
    .map((part) => part.split(":"))
    .filter(([k, v]) => v?.toLowerCase() === query && FORM_NAMES[k])
    .map(([k]) => FORM_NAMES[k]);
  return names.length ? [...new Set(names)].join("、") : undefined;
}

// 常见规则变形的兜底（lemma 表里没有时）
function guessBases(w: string): string[] {
  const out: string[] = [];
  if (w.endsWith("ies")) out.push(w.slice(0, -3) + "y");
  if (w.endsWith("es")) out.push(w.slice(0, -2));
  if (w.endsWith("s")) out.push(w.slice(0, -1));
  if (w.endsWith("ied")) out.push(w.slice(0, -3) + "y");
  if (w.endsWith("ed")) out.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith("ing")) out.push(w.slice(0, -3), w.slice(0, -3) + "e");
  if (w.endsWith("ly")) out.push(w.slice(0, -2));
  if (w.endsWith("'s")) out.push(w.slice(0, -2));
  return out.filter((x) => x.length > 1);
}

/**
 * 英式拼写换成美式（词典里多半只有美式，或者英式那条只写"= democratize"）：
 * democratised → democratized、colour → color、centre → center、travelled → traveled、defence → defense、analyse → analyze
 */
function americanize(w: string): string[] {
  const rules: [RegExp, string][] = [
    [/is(e|es|ed|ing|er|ers|ation|ations|ational)$/, "iz$1"],
    [/ys(e|es|ed|ing)$/, "yz$1"],
    [/our(s|ed|ing|ful|fully|able|ite|ites|less|ism)?$/, "or$1"],
    [/([^aeiou])re(s|d)?$/, "$1er$2"],
    [/ll(ed|ing|er|ers)$/, "l$1"],
    [/ence(s)?$/, "ense$1"],
    [/ogue(s)?$/, "og$1"],
    [/ae/, "e"],
    [/oe/, "e"],
  ];
  return rules.filter(([re]) => re.test(w)).map(([re, to]) => w.replace(re, to));
}

/** 缩写：you'll = you will；won't = will not */
const CONTRACTION: Record<string, string> = { "n't": "not", "'ll": "will", "'d": "would / had", "'re": "are", "'ve": "have", "'m": "am" };
const IRREGULAR_NT: Record<string, string> = { wo: "will", ca: "can", sha: "shall", ai: "am" };

/** 查词入口：词典数据缺失（比如日语词典还没构建）或网络异常时当作查不到，不把异常抛给界面 */
export async function lookup(raw: string): Promise<LookupResult | null> {
  try {
    return await lookupInner(raw);
  } catch {
    return null;
  }
}

/**
 * 查词：先查原词，再按词形还原表和规则找原形；还查不到的，试英式拼写、缩写；
 * 连字符复合词整体查不到就分开查（gallery-going：gallery + going，以前只给 gallery）
 */
async function lookupInner(raw: string): Promise<LookupResult | null> {
  const query = raw.trim().replace(/[’]/g, "'").toLowerCase();
  if (!query) return null;
  const plain = await lookupPlain(query);
  if (plain) return plain;
  // 日语：直接查不到时按活用规则剥回辞书形候选（食べました → 食べる）；英语分支完全不经过这里
  if (activeProfile().code === "ja") return lookupJapanese(query);
  for (const v of americanize(query)) {
    const r = await lookupPlain(v);
    if (r) return { ...r, query, form: r.form ? `${r.form}（英式拼写）` : "英式拼写" };
  }
  const c = query.match(/^([a-z]+?)(n't|'ll|'d|'re|'ve|'m)$/);
  if (c) {
    const head = c[2] === "n't" && IRREGULAR_NT[c[1]] ? IRREGULAR_NT[c[1]] : c[1];
    const r = await lookupPlain(head);
    if (r) return { ...r, query, form: `缩写（= ${head} ${CONTRACTION[c[2]]}）` };
  }
  if (query.includes("-")) {
    const parts: LookupResult[] = [];
    for (const part of query.split("-")) {
      const r = part.length > 1 ? await lookup(part) : null;
      if (r) parts.push(r);
    }
    if (parts.length) return { query, lemma: parts[0].lemma, entry: parts[0].entry, parts };
  }
  return null;
}

async function lookupPlain(query: string): Promise<LookupResult | null> {
  // 词形表可能缺（如日语词典还没建词形表）：读不到当空表，只查原词
  const lemmaMap: Record<string, string> = await loadLemma().catch(() => ({}));
  const base = lemmaMap[query];
  if (base) {
    const entry = await getEntry(base);
    if (entry) return { query, lemma: base, entry, form: describeForm(query, entry) };
  }
  const direct = await getEntry(query);
  if (direct) return { query, lemma: query, entry: direct };
  for (const guess of guessBases(query)) {
    const entry = await getEntry(lemmaMap[guess] ?? guess);
    if (entry) return { query, lemma: entry.w.toLowerCase(), entry, form: describeForm(query, entry) };
  }
  return null;
}

/** 候选词形是否在词典里：有词形表回指就用回指，否则它自己；只读词形表 + 分片，不碰 db */
async function jaBaseOf(cand: string): Promise<string | null> {
  const lemmaMap: Record<string, string> = await loadLemma().catch(() => ({}));
  const base = lemmaMap[cand] ?? cand;
  const shard = await loadShard(shardOf(base));
  return shard[base] ? base : null;
}

/**
 * 日语查词兜底：活用形（食べました / 書けば / 話しちゃった）在词典里只有辞书形，
 * 先按 jaInflect 的规则剥出候选，用分片判定哪个候选是真词，命中后再走 lookupPlain 组装完整结果。
 * 候选按剥离层数从浅到深试，先命中的优先（浅层更接近原词）。
 */
async function lookupJapanese(query: string): Promise<LookupResult | null> {
  for (const cand of jaDeinflect(query)) {
    let base: string | null;
    try {
      base = await jaBaseOf(cand.form);
    } catch {
      return null; // 词典数据缺失 / 网络异常：不再一个一个候选试下去
    }
    if (!base) continue;
    const r = await lookupPlain(cand.form);
    if (r) return { ...r, query, form: r.form ? `${r.form}（活用形·${cand.reason || "变形"}）` : `活用形·${cand.reason || "变形"}` };
  }
  return null;
}

/** 只做词形还原，不加载释义（用于标记生词） */
export async function toLemma(raw: string): Promise<string> {
  const q = raw.toLowerCase().replace(/[’]/g, "'");
  const map = await loadLemma().catch(() => ({} as Record<string, string>));
  if (map[q]) return map[q];
  // 日语活用形：读词典判定还原出的辞书形才是生词本里的键（食べました → 食べる）
  if (activeProfile().code === "ja" && q) {
    for (const cand of jaDeinflect(q)) {
      try {
        const base = await jaBaseOf(cand.form);
        if (base) return base;
      } catch {
        break; // 词典缺失：按原词兜底
      }
    }
  }
  return q;
}

export const TAG_LABELS: Record<string, string> = {
  zk: "中考",
  gk: "高考",
  cet4: "四级",
  cet6: "六级",
  ky: "考研",
  toefl: "托福",
  ielts: "雅思",
  gre: "GRE",
  "jlpt-n5": "N5",
  "jlpt-n4": "N4",
  "jlpt-n3": "N3",
  "jlpt-n2": "N2",
  "jlpt-n1": "N1",
};

export function translationLines(entry: DictEntry): string[] {
  return entry.t.split("\n").filter(Boolean);
}

/** 优先返回真题语境与高频常见释义；若无则提取词典最常见简明义（绝不混入生僻杂项） */
export function shortTranslation(entry: DictEntry, max = 2): string {
  if (entry.k) return entry.k;
  const clean = conciseDictFallback(entry.t, max);
  return clean.length ? clean.join("；") : translationLines(entry).slice(0, max).join("；");
}

/** 优先按词性分行返回真题语境与高频常见释义；若无则回退精简常见义 */
export function coreLines(entry: DictEntry, max = 2): string[] {
  if (entry.k) return entry.k.split(/[；;\n]\s*/).filter(Boolean);
  const clean = conciseDictFallback(entry.t, max);
  return clean.length ? clean : translationLines(entry).slice(0, max);
}

export function phonetic(entry: DictEntry): string | undefined {
  return entry.p ? `/${entry.p}/` : undefined;
}

export interface BookInfo {
  id: string;
  name: string;
  count: number;
  /** 用户自定义词书（存在资料库 books/ 下，不进学习数据快照） */
  custom?: boolean;
}

let bookMetaCache: Promise<BookInfo[]> | null = null;
export function loadBookMeta(): Promise<BookInfo[]> {
  if (!bookMetaCache) {
    bookMetaCache = (async () => {
      const profile = activeProfile();
      dictMissing = false;
      const meta = await getJson<{ books: BookInfo[] }>(`${profile.dictBase}/meta.json`);
      const books = [...meta.books];
      // 雅思词书的兜底是英语特有的
      if (profile.code === "en" && !books.some((b) => b.id === "ielts")) {
        try {
          const ieltsEntries = await loadBook("ielts");
          if (Array.isArray(ieltsEntries) && ieltsEntries.length > 0) {
            books.push({ id: "ielts", name: "雅思核心词汇", count: ieltsEntries.length });
          }
        } catch {
          // 未解压雅思数据包时不显示雅思词书
        }
      }
      return books;
    })().catch(() => {
      // 该语言的词书数据还没构建（或网络异常）：当作没有词书，不把异常抛给页面；记下缺失，让界面给明确提示
      bookMetaCache = null;
      dictMissing = true;
      return [] as BookInfo[];
    });
  }
  // 自定义词书可随时增删改，轻量地每次合并最新列表
  return bookMetaCache.then(async (builtin) => {
    const lang = activeProfile().code;
    const customs: BookInfo[] = (await listCustomBooks())
      .filter((b) => !b.language || b.language === lang)
      .map((b) => ({ id: b.id, name: b.name, count: b.count, custom: true }));
    const byId = new Map<string, BookInfo>();
    for (const b of [...builtin, ...customs]) byId.set(b.id, b);
    return [...byId.values()];
  });
}

const bookCache = new Map<string, Promise<DictEntry[]>>();
export function loadBook(id: string): Promise<DictEntry[]> {
  let p = bookCache.get(id);
  if (!p) {
    p = (async () => {
      const customs = await listCustomBooks();
      if (customs.some((c) => c.id === id)) {
        const b = await readCustomBook(id);
        return b.entries;
      }
      const [list, coreMap] = await Promise.all([getJson<DictEntry[]>(`${activeProfile().dictBase}/books/${id}.json`), loadCore()]);
      return list.map((e) => {
        const c = coreMap[e.w.toLowerCase()];
        return c ? { ...e, k: c.m, n: c.n } : e;
      });
    })();
    p.catch(() => bookCache.delete(id));
    bookCache.set(id, p);
  }
  return p;
}

/** 自定义词书变动后清掉相关缓存 */
export function invalidateBookCache(): void {
  bookMetaCache = null;
  bookCache.clear();
}

/**
 * 卷子打开后在后台把查词要用的文件先取进缓存：词形表、真题核心释义、短语表，再按卷面单词首字母出现多少依次取词典分片和词根分片。
 * 只下载不解析（进 Service Worker / 浏览器缓存），点词时就不用现等网络。一个接一个取，不和原卷抢带宽
 */
export async function warmDict(words: string[], signal: AbortSignal) {
  const profile = activeProfile();
  const count = new Map<string, number>();
  for (const w of words) {
    const s = shardOf(w.toLowerCase());
    if (s !== "_") count.set(s, (count.get(s) ?? 0) + 1);
  }
  const letters = [...count].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  const urls = [
    `${profile.dictBase}/lemma.json`,
    coreDictUrl(),
    ...(profile.hasPhrases ? [`${profile.dictBase}/phrases.json`] : []),
    ...letters.flatMap((s) => [
      `${profile.dictBase}/shards/${s}.json`,
      ...(profile.hasRoots ? [`${profile.dictBase}/roots/${s}.json`] : []),
    ]),
  ];
  for (const u of urls) {
    if (signal.aborted) return;
    // 低优先级：点词、翻页的请求先走
    const p = fetch(u, { signal, priority: "low" } as RequestInit).then((r) => r.blob());
    warming.set(u, p);
    try {
      await p;
    } catch {
      return;
    } finally {
      warming.delete(u);
    }
  }
}
