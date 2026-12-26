import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { loadLemma } from "@/lib/dict";
import { jaDeinflect } from "@/lib/jaInflect";
import { activeProfile, type LangCode } from "@/lib/lang";
import { BLANK_RE, sentenceAt as sentenceAtLang, tokenizeWords } from "@/lib/tokenize";
import { cn } from "@/lib/utils";

/** 取出 index 所在的那句话（实际逻辑在 tokenize.ts，按当前语言分派） */
export function sentenceAt(text: string, index: number, lang: LangCode = activeProfile().code): string {
  return sentenceAtLang(text, index, lang);
}


export interface WordClick {
  word: string;
  sentence: string;
  rect: DOMRect;
  el?: HTMLElement; // 正文里的词（结构化文本）有元素；原卷上的词没有，用页码和序号
  page?: number;
  index?: number;
  nth?: number; // 原卷上的词：它是这句里第几个（从 0 数）同样开头的词，原句里只加粗这一处
}

interface WordCtx {
  onWord?: (hit: WordClick) => void;
  marks: boolean;
}

const Ctx = createContext<WordCtx>({ marks: false });

export type VocabMarks = { vocab: Set<string>; lemma: Record<string, string> };

const normTokEn = (t: string) => t.toLowerCase().replace(/’/g, "'").replace(/^[^a-z']+|[^a-z']+$/g, "");
/** 英语沿用旧规则；日语走词典的规格化（NFKC、保留假名汉字长音符、去标点空白） */
const normTok = (t: string) => (activeProfile().code === "ja" ? activeProfile().normalizeWord(t) : normTokEn(t));
const phraseIndex = new WeakMap<Set<string>, Map<string, { toks: string[]; key: string }[]>>();
/** 生词本里的短语按第一个词归好：focus on → focus: [[focus, on]] */
function phrasesOf(vocab: Set<string>) {
  let idx = phraseIndex.get(vocab);
  if (!idx) {
    idx = new Map();
    for (const v of vocab) {
      // 日语没有词间空格：短语按正文同一套分词切开（気が付く → 気 / が / 付く），英语仍按空白切
      const toks = (activeProfile().code === "ja" ? tokenizeWords(v).map((t) => t.word) : v.split(/\s+/)).map(normTok).filter(Boolean);
      if (toks.length < 2) continue;
      idx.set(toks[0], [...(idx.get(toks[0]) ?? []), { toks, key: v }]);
    }
    phraseIndex.set(vocab, idx);
  }
  return idx;
}

/**
 * 一串词里哪些是生词本里的词或短语（词形变了也认：students、focused on）。
 * hits：词的序号 → 是不是这个词/短语的最后一个（小标记画在最后）；keys：命中的生词本条目。
 * sent：每个词在第几句，短语不跨句。
 */
// 日语活用形缓存：食べました → [食べる, 食べる候補…]（同一段正文每次重画不重复算）
const jaCandCache = new Map<string, string[]>();
function jaCandidates(k: string): string[] {
  let c = jaCandCache.get(k);
  if (!c) {
    c = jaDeinflect(k).map((x) => x.form);
    if (jaCandCache.size > 4000) jaCandCache.clear();
    jaCandCache.set(k, c);
  }
  return c;
}

export function vocabHits(tokens: string[], m: VocabMarks, sent?: number[]) {
  const hits = new Map<number, boolean>();
  const keys = new Set<string>();
  if (!m.vocab.size) return { hits, keys };
  const phrases = phrasesOf(m.vocab);
  const ja = activeProfile().code === "ja";
  // alts：这个词的各种可能写法（原词形、词形表回指的原形；日语再加去活用候选，如 食べました→食べる）
  const forms = tokens.map((t) => {
    const k = normTok(t);
    const base = m.lemma[k] ?? k;
    const alts = [k, base];
    if (ja && k && !m.vocab.has(k) && !m.vocab.has(base)) {
      for (const c of jaCandidates(k)) if (!alts.includes(c)) alts.push(c);
    }
    return alts;
  });
  forms.forEach((alts, i) => {
    const k = alts[0];
    const base = alts[1];
    if (!k) return;
    const word = m.vocab.has(k) ? k : m.vocab.has(base) ? base : alts.find((a) => m.vocab.has(a)) ?? null;
    if (word) {
      keys.add(word);
      if (!hits.has(i)) hits.set(i, true);
    }
    for (const { toks: p, key } of [...(phrases.get(k) ?? []), ...(base !== k ? (phrases.get(base) ?? []) : [])]) {
      const end = i + p.length - 1;
      if (end >= forms.length || (sent && sent[end] !== sent[i])) continue;
      if (!p.every((t, j) => forms[i + j].includes(t))) continue;
      keys.add(key);
      for (let j = i; j < end; j++) hits.set(j, hits.get(j) ?? false);
      hits.set(end, true);
    }
  });
  return { hits, keys };
}

/** 生词本里的词（原形）和词形还原表，用来在正文里标出生词 */
export function useVocabMarks(enabled: boolean) {
  const words = useLiveQuery(() => (enabled ? db.vocab.toCollection().primaryKeys() : []), [enabled]);
  const [lemma, setLemma] = useState<Record<string, string> | null>(null);
  // 词形表 170KB：生词本是空的就不下；有生词也等几秒再下，别和卷面第一页抢带宽（慢网下第一页要先出来）
  const hasWords = !!words?.length;
  useEffect(() => {
    if (!enabled || !hasWords) return;
    const t = window.setTimeout(() => loadLemma().then(setLemma, () => setLemma({})), 4000);
    return () => clearTimeout(t);
  }, [enabled, hasWords]);
  // 同一份词表返回同一个对象：考场每次渲染都把它传给每一页，换了对象每页都要重画
  const key = words?.join("\n") ?? "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ vocab: new Set(words ?? []), lemma: lemma ?? {} }), [key, lemma]);
}

const MarksCtx = createContext<VocabMarks>({ vocab: new Set(), lemma: {} });

export function WordTextProvider({
  onWord,
  marks,
  children,
}: {
  onWord?: (hit: WordClick) => void;
  marks: boolean;
  children: ReactNode;
}) {
  const markData = useVocabMarks(marks);
  const value = useMemo(() => ({ onWord, marks }), [onWord, marks]);
  return (
    <Ctx.Provider value={value}>
      <MarksCtx.Provider value={markData}>{children}</MarksCtx.Provider>
    </Ctx.Provider>
  );
}

/**
 * 把一段英文渲染成可点击查词的文本。
 * 点击用事件委托，避免给每个词绑定回调。
 */
export const WordText = memo(function WordText({
  text,
  renderBlank,
  className,
  as: Tag = "span",
  trigger = "click",
  ranges,
}: {
  text: string;
  renderBlank?: (num: number) => ReactNode;
  className?: string;
  as?: "span" | "p" | "div";
  /** hold：点一下留给外层（比如听力面板里点句子定位），长按或右键才查词 */
  trigger?: "click" | "hold";
  /** 给一段字符范围 [a, b) 里的词加样式（外刊的高亮、划线） */
  ranges?: { a: number; b: number; cls: string }[];
}) {
  const { onWord, marks } = useContext(Ctx);
  const { vocab, lemma } = useContext(MarksCtx);
  const hold = useRef<{ timer: number; x: number; y: number } | null>(null);
  const held = useRef(false);

  const fire = (el: HTMLElement) => {
    if (!onWord) return;
    const offset = Number(el.dataset.o);
    onWord({ word: el.textContent ?? "", sentence: sentenceAt(text, offset), rect: el.getBoundingClientRect(), el });
  };
  const wordAt = (e: { target: EventTarget | null }) => (e.target as HTMLElement).closest<HTMLElement>(".w");

  const onClick = (e: MouseEvent) => {
    if (trigger === "hold") {
      // 刚长按过：这次点击不再往上冒（外层会当成"点句子"）
      if (held.current) {
        held.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const el = wordAt(e);
    if (el) fire(el);
  };
  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  const onPointerDown = (e: PointerEvent) => {
    const el = wordAt(e);
    cancelHold();
    held.current = false;
    if (!el || !onWord) return;
    hold.current = {
      x: e.clientX,
      y: e.clientY,
      timer: window.setTimeout(() => {
        held.current = true;
        hold.current = null;
        fire(el);
      }, 450),
    };
  };
  const onPointerMove = (e: PointerEvent) => {
    if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 8) cancelHold();
  };
  const onContextMenu = (e: MouseEvent) => {
    const el = wordAt(e);
    if (!el || !onWord) return;
    e.preventDefault();
    cancelHold();
    if (!held.current) fire(el);
    held.current = true;
  };

  const parts: ReactNode[] = [];
  let last = 0;
  // 生词本里的词和短语：整段一起找（短语跨好几个词）
  const marked = useMemo(() => {
    if (!marks) return null;
    const ms = tokenizeWords(text);
    // 词之间隔着句号、问号等就算下一句，短语不跨句（日语没有空格，同样按标点断句）
    let n = 0;
    const sent = ms.map((m, i) => (i && /[.!?;:。！？；：]/.test(text.slice(ms[i - 1].index + ms[i - 1].word.length, m.index)) ? ++n : n));
    return vocabHits(ms.map((m) => m.word), { vocab, lemma }, sent).hits;
  }, [marks, text, vocab, lemma]);
  let tok = 0;
  // 词之间的空格、数字也要跟着标（高亮连成一片）
  const gap = (t: string, at: number) => {
    const cls = ranges?.filter((r) => at >= r.a && at + t.length <= r.b).map((r) => r.cls);
    return cls?.length ? <span key={`g${at}`} className={cn(cls.map((c) => `${c}-gap`))}>{t}</span> : t;
  };
  const pushWords = (chunk: string, base: number) => {
    let i = 0;
    for (const m of tokenizeWords(chunk)) {
      if (m.index > i) parts.push(gap(chunk.slice(i, m.index), base + i));
      const w = m.word;
      const hit = marked?.get(tok++);
      parts.push(
        <span key={base + m.index} className={cn("w", hit != null && "is-vocab", hit && "is-vocab-end", ranges?.filter((r) => base + m.index >= r.a && base + m.index < r.b).map((r) => r.cls))} data-o={base + m.index}>
          {w}
        </span>,
      );
      i = m.index + w.length;
    }
    if (i < chunk.length) parts.push(chunk.slice(i));
  };
  for (const m of text.matchAll(BLANK_RE)) {
    pushWords(text.slice(last, m.index), last);
    parts.push(<Fragment key={`b${m.index}`}>{renderBlank ? renderBlank(Number(m[1])) : `____(${m[1]})`}</Fragment>);
    last = m.index! + m[0].length;
  }
  pushWords(text.slice(last), last);

  if (trigger === "hold") {
    return (
      <Tag className={cn(className, "select-none [-webkit-touch-callout:none]")} onClick={onClick} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={cancelHold} onContextMenu={onContextMenu}>
        {parts}
      </Tag>
    );
  }
  return (
    <Tag className={className} onClick={onWord ? onClick : undefined}>
      {parts}
    </Tag>
  );
});
