import { useEffect, useState } from "react";
import { loadLemma } from "@/lib/dict";
import { activeProfile } from "@/lib/lang";
import { tokenizeWords } from "@/lib/tokenize";

/** 在句子里高亮某个词（英语包括它的变形，如 study / studies / studied；日语按词典规格化比较） */
export function HighlightSentence({ sentence, word, className }: { sentence: string; word: string; className?: string }) {
  const [lemma, setLemma] = useState<Record<string, string> | null>(null);
  const ja = activeProfile().code === "ja";
  useEffect(() => {
    if (ja) return;
    loadLemma().then(setLemma, () => setLemma({}));
  }, [ja]);
  const norm = (t: string) => (ja ? activeProfile().normalizeWord(t) : t.toLowerCase());
  const target = norm(word);
  // 日语没有空格，按 tokenizeWords 切出词，中间的空隙原样拼回去
  const toks = tokenizeWords(sentence);
  const parts: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const t of toks) {
    if (t.index > last) parts.push({ text: sentence.slice(last, t.index), hit: false });
    const lower = norm(t.word);
    const hit = lower === target || (!ja && lemma?.[lower] === word);
    parts.push({ text: t.word, hit });
    last = t.index + t.word.length;
  }
  if (last < sentence.length) parts.push({ text: sentence.slice(last), hit: false });
  return (
    <span className={className}>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="rounded-[3px] bg-[var(--mark)] px-0.5 text-text">
            {p.text}
          </mark>
        ) : (
          p.text
        ),
      )}
    </span>
  );
}
