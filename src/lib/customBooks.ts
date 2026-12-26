import { invoke } from "@tauri-apps/api/core";
import { getActiveLang } from "./lang";
import type { DictEntry } from "./dict";
import { IS_TAURI } from "./runtime";

/**
 * 自定义词书（学习材料层）：存在资料库目录的 books/<id>.json，和内置只读词书分开，
 * 不进学习数据快照；想跨设备带词书，把资料库目录设到同步盘即可。
 *
 * 同名词条优先于内置词典：内置词书内容不完整时，在自定义词书里补一条即可覆盖/补充释义，
 * 并附加例句 ex、语法 gram、近义词 syn、反义词 ant、备注 note。
 */

export interface CustomBookEntry extends DictEntry {
  w: string;
  t: string;
  p?: string;
  k?: string;
  ex?: { s: string; zh?: string }[];
  gram?: string;
  syn?: string[];
  ant?: string[];
  note?: string;
}

export interface CustomBook {
  id: string;
  name: string;
  language: string;
  entries: CustomBookEntry[];
}

export interface CustomBookMeta {
  id: string;
  name: string;
  language: string;
  count: number;
  updated_at: number;
}

export const canCustomBooks = () => IS_TAURI;

export async function listCustomBooks(): Promise<CustomBookMeta[]> {
  if (!IS_TAURI) return [];
  return invoke<CustomBookMeta[]>("custom_books_list").catch(() => []);
}

export async function readCustomBook(id: string): Promise<CustomBook> {
  const v = await invoke<unknown>("custom_books_read", { id });
  return normalizeBook(v, id);
}

export async function writeCustomBook(book: CustomBook): Promise<CustomBookMeta> {
  return invoke<CustomBookMeta>("custom_books_write", { id: book.id, data: book });
}

export async function deleteCustomBook(id: string): Promise<void> {
  await invoke("custom_books_delete", { id });
  invalidateCustomEntries();
}

/** 把 JSON（对象或数组）/ CSV 文本解析成自定义词书 */
export function parseBookText(text: string, fileName: string, lang = getActiveLang()): CustomBook {
  const id = fileName.replace(/\.(json|csv|txt)$/i, "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60) || `book_${Date.now()}`;
  let raw: unknown;
  let name = fileName.replace(/\.(json|csv|txt)$/i, "");
  if (/\.csv$/i.test(fileName)) {
    const lines = text.replace(/^\ufeff/, "").split(/\r?\n/).filter((l) => l.trim());
    const cells = csvRow;
    const head = cells(lines[0] ?? "");
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
    const iw = col("单词", "word", "w");
    const ip = col("读音", "音标", "p", "reading");
    const ik = col("核心释义", "k");
    const it = col("完整释义", "释义", "t", "meaning");
    const iex = col("例句", "ex");
    const igr = col("语法", "gram", "grammar");
    const isyn = col("近义词", "syn");
    const iant = col("反义词", "ant");
    const inote = col("备注", "note");
    raw = lines.slice(1).map((l) => {
      const c = cells(l);
      const get = (i: number) => (i >= 0 ? c[i] ?? "" : "");
      const entries: CustomBookEntry = { w: get(iw), t: get(it) || get(ik) };
      if (get(ip)) entries.p = get(ip);
      if (get(ik)) entries.k = get(ik);
      const ex = splitList(get(iex), /\n/).map((s) => {
        const [sentence, zh] = s.split(/\s*\|\s*|\t/);
        return { s: sentence.trim(), zh: zh?.trim() || undefined };
      }).filter((x) => x.s);
      if (ex.length) entries.ex = ex;
      if (get(igr)) entries.gram = get(igr);
      const syn = splitList(get(isyn));
      if (syn.length) entries.syn = syn;
      const ant = splitList(get(iant));
      if (ant.length) entries.ant = ant;
      if (get(inote)) entries.note = get(inote);
      return entries;
    }).filter((e: CustomBookEntry) => e.w);
    return { id, name, language: lang, entries: raw as CustomBookEntry[] };
  }
  raw = JSON.parse(text.replace(/^\ufeff/, ""));
  return normalizeBook(raw, id, name, lang);
}

function csvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function splitList(s: string, sep: RegExp = /[;；、,，\n]/): string[] {
  return (s ?? "").split(sep).map((x) => x.trim()).filter(Boolean);
}

/** 兼容：对象（含 id/name/language/entries）、词条数组、或 {词: 释义} 映射 */
export function normalizeBook(v: unknown, id: string, fallbackName?: string, lang = getActiveLang()): CustomBook {
  const name = fallbackName ?? (typeof v === "object" && v !== null && "name" in v ? String((v as { name?: string }).name || id) : id);
  const language = typeof v === "object" && v !== null && "language" in v ? String((v as { language?: string }).language || lang) : lang;
  let entries: CustomBookEntry[] = [];
  if (Array.isArray(v)) {
    entries = v.map((e) => normalizeEntry(e)).filter((e): e is CustomBookEntry => e !== null);
  } else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.entries)) {
      entries = o.entries.map((e) => normalizeEntry(e)).filter((e): e is CustomBookEntry => e !== null);
    } else {
      entries = Object.entries(o)
        .filter(([_k, val]) => typeof val === "string" || (val && typeof val === "object"))
        .map(([k, val]) => normalizeEntry(typeof val === "string" ? { w: k, t: val } : { w: k, ...(val as object) }))
        .filter((e): e is CustomBookEntry => e !== null);
    }
  }
  return { id, name, language, entries };
}

function normalizeEntry(e: unknown): CustomBookEntry | null {
  if (!e || typeof e !== "object") return null;
  const o = e as Record<string, unknown>;
  const w = String(o.w ?? o.word ?? "").trim();
  if (!w) return null;
  const t = String(o.t ?? o.meaning ?? o.zh ?? "").trim();
  const out: CustomBookEntry = { w, t };
  if (o.p) out.p = String(o.p);
  if (o.k) out.k = String(o.k);
  if (Array.isArray(o.ex)) out.ex = o.ex.map((x) => typeof x === "string" ? { s: x } : { s: String((x as { s?: string }).s ?? ""), zh: (x as { zh?: string }).zh }).filter((x) => x.s);
  else if (typeof o.ex === "string" && o.ex.trim()) out.ex = [{ s: String(o.ex) }];
  if (o.gram) out.gram = String(o.gram);
  if (Array.isArray(o.syn)) out.syn = o.syn.map(String);
  else if (typeof o.syn === "string") out.syn = splitList(String(o.syn));
  if (Array.isArray(o.ant)) out.ant = o.ant.map(String);
  else if (typeof o.ant === "string") out.ant = splitList(String(o.ant));
  if (o.note) out.note = String(o.note);
  if (Array.isArray(o.tags)) out.tags = o.tags.map(String);
  if (typeof o.f === "number") out.f = o.f;
  return out;
}

let customCache: Promise<Map<string, DictEntry>> | null = null;

/** 当前语言的所有自定义词书词条，按词形合并成一张表（后写的覆盖先写的） */
export function loadCustomEntries(): Promise<Map<string, DictEntry>> {
  if (!customCache) {
    customCache = (async () => {
      const map = new Map<string, DictEntry>();
      const lang = getActiveLang();
      for (const meta of await listCustomBooks()) {
        if (meta.language && meta.language !== lang) continue;
        try {
          const book = await readCustomBook(meta.id);
          for (const e of book.entries) map.set(e.w.toLowerCase(), e);
        } catch {
          /* 单个词书损坏不影响其他 */
        }
      }
      return map;
    })();
  }
  return customCache;
}

export function invalidateCustomEntries(): void {
  customCache = null;
}
