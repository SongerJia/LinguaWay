import type { DictEntry } from "./dict";
import { activeProfile } from "./lang";

/*
 * 在线兜底查词（2026-11-12，用户同意）：离线词典（ECDICT）查不到的词和短语——in an age of、microplastics、
 * 扫描卷认错的 govemment——去有道词典查。浏览器不能直接跨域请求有道，走站点自己的转发 /yd/?q=…
 * （武汉服务器 nginx：deploy/nginx-cn/yingyu-site.conf；开发时 vite.config.ts 的 server.proxy）。
 * 断网、转发不通、超时都当查不到，不影响离线查词。和有道发音一样，给别人用之前要换成有授权的来源。
 *
 * 日语也走同一个转发（&le=jap）。有道日语的返回结构和英语不同：释义在 jc.word[].trs，
 * 假名读音在 newjc.word.head.pjm；解析后整理成同一个 DictEntry。
 */

export interface OnlineResult {
  entry: DictEntry; // 有道的释义整理成和离线词典一样的条目（加入生词本时存这个）
  typos: { word: string; trans?: string }[]; // 有道猜的正确拼写（扫描卷认错的词）
}

const cache = new Map<string, Promise<OnlineResult | null>>();

type Tr = { tr?: { l?: { i?: (string | { "#text"?: string })[] } }[] };
interface YdJson {
  ec?: { word?: { usphone?: string; ukphone?: string; trs?: Tr[]; "return-phrase"?: { l?: { i?: string } } }[] };
  web_trans?: { "web-translation"?: { key?: string; trans?: { value?: string }[] }[] };
  typos?: { typo?: { word?: string; trans?: string }[] };
  /** 日语：现代日汉汉日词典 */
  jc?: { word?: { origin?: string; trs?: { pos?: string; tr?: { l?: { i?: string[] } }[] }[]; "return-phrase"?: { l?: { i?: string } } }[] };
  /** 日语：新日汉（带假名读音 head.pjm） */
  newjc?: { word?: { head?: { hw?: string; pjm?: string } } };
  simple?: { word?: { "return-phrase"?: string }[] };
}

/** 用网络释义里和查的词一样的那条兜底（短语常常只有这个） */
function webTrans(q: string, d: YdJson): string | null {
  const web = d.web_trans?.["web-translation"]?.find((x) => x.key?.toLowerCase() === q.toLowerCase());
  const vals = (web?.trans ?? []).map((x) => x.value?.trim()).filter((x): x is string => !!x);
  return vals.length ? vals.slice(0, 4).join("；") : null;
}

function parse(q: string, d: YdJson): OnlineResult | null {
  const w = d.ec?.word?.[0];
  const lines: string[] = [];
  for (const t of w?.trs ?? [])
    for (const tr of t.tr ?? [])
      for (const i of tr.l?.i ?? []) {
        const s = (typeof i === "string" ? i : (i["#text"] ?? "")).trim();
        if (s) lines.push(s);
      }
  // 词典释义没有：用网络释义里和查的词一样的那条（短语常常只有这个）
  if (!lines.length) {
    const vals = webTrans(q, d);
    if (vals) lines.push(vals);
  }
  const typos = (d.typos?.typo ?? []).filter((t) => t.word).map((t) => ({ word: t.word!, trans: t.trans }));
  if (!lines.length && !typos.length) return null;
  const phone = w?.usphone || w?.ukphone;
  return {
    entry: { w: w?.["return-phrase"]?.l?.i || q, p: phone || undefined, t: lines.slice(0, 6).join("\n") },
    typos,
  };
}

/** 有道日语（le=jap）：释义在 jc.word[].trs（pos + 中文义项），假名读音在 newjc.word.head.pjm */
function parseJa(q: string, d: YdJson): OnlineResult | null {
  const w = d.jc?.word?.[0];
  const lines: string[] = [];
  for (const t of w?.trs ?? []) {
    const senses: string[] = [];
    for (const tr of t.tr ?? [])
      for (const i of tr.l?.i ?? []) {
        const s = (i ?? "").trim();
        if (s) senses.push(s);
      }
    if (senses.length) lines.push(`${t.pos ? `${t.pos} ` : ""}${senses.join("；")}`);
  }
  if (!lines.length) {
    const vals = webTrans(q, d);
    if (vals) lines.push(vals);
  }
  if (!lines.length) return null;
  const reading = (d.newjc?.word?.head?.pjm ?? d.simple?.word?.[0]?.["return-phrase"] ?? w?.["return-phrase"]?.l?.i ?? "")
    .replace(/[·・]/g, "")
    .trim();
  const head = w?.origin || d.newjc?.word?.head?.hw || q;
  return {
    entry: { w: head, p: reading || undefined, t: lines.slice(0, 6).join("\n") },
    typos: [],
  };
}

/** 有道查一个词或短语；查不到、不通、超时返回 null。同一个词只查一次 */
export function lookupOnline(raw: string): Promise<OnlineResult | null> {
  const q = raw.trim().replace(/[’]/g, "'").replace(/\s+/g, " ");
  if (!q || q.length > 60 || (typeof navigator !== "undefined" && navigator.onLine === false)) return Promise.resolve(null);
  const ja = activeProfile().code === "ja";
  const key = `${ja ? "ja:" : ""}${q.toLowerCase()}`;
  let p = cache.get(key);
  if (!p) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    p = fetch(`/yd/?q=${encodeURIComponent(q)}&le=${ja ? "jap" : "eng"}`, { signal: ctrl.signal })
      .then((r) => (r.ok && (r.headers.get("content-type") ?? "").includes("json") ? (r.json() as Promise<YdJson>) : null))
      .then((d) => (d ? (ja ? parseJa(q, d) : parse(q, d)) : null))
      .catch(() => null)
      .finally(() => clearTimeout(timer));
    // 失败的不缓存，下次再试
    p.then((r) => r === null && cache.delete(key));
    cache.set(key, p);
  }
  return p;
}
