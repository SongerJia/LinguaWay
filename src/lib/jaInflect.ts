/**
 * 日语活用形还原（去活用）：把「食べました」「書けば」「話しちゃった」这类活用后的表层形，
 * 按规则一层层剥回辞书形候选，交给词典去判定哪一个是真词。
 *
 * 设计原则：
 * - 纯函数、不依赖词典、不碰网络：只产出候选，命中与否由 lib/dict.ts 查词典决定；
 * - 规则宁可多产候选（多产无害：查不到就跳过），不要漏；
 * - 英语分支完全不经过这里（dict.ts 只在当前语言是日语且直接查词失败时才调）。
 */

export interface JaCandidate {
  /** 还原出的候选辞书形 */
  form: string;
  /** 剥离层数（越小越接近原词） */
  depth: number;
  /** 这一层用的规则类别，如「ます形」「て形」（给调试和单测用） */
  reason: string;
}

type Rule = { from: string; to: string; reason: string };

/** 五段动词：あ段 → う段（ない形・受身・使役） */
const A_ROW: [string, string][] = [
  ["わ", "う"],
  ["か", "く"],
  ["が", "ぐ"],
  ["さ", "す"],
  ["た", "つ"],
  ["な", "ぬ"],
  ["ば", "ぶ"],
  ["ま", "む"],
  ["ら", "る"],
];
/** 五段动词：い段 → う段（ます形・て形・たい） */
const I_ROW: [string, string][] = [
  ["い", "う"],
  ["き", "く"],
  ["ぎ", "ぐ"],
  ["し", "す"],
  ["ち", "つ"],
  ["に", "ぬ"],
  ["び", "ぶ"],
  ["み", "む"],
  ["り", "る"],
];
/** 五段动词：え段 → う段（仮定形・可能形・命令形） */
const E_ROW: [string, string][] = [
  ["え", "う"],
  ["け", "く"],
  ["げ", "ぐ"],
  ["せ", "す"],
  ["て", "つ"],
  ["ね", "ぬ"],
  ["べ", "ぶ"],
  ["め", "む"],
  ["れ", "る"],
];
/** 五段动词：お段 → う段（意志形：書こう → 書く） */
const O_ROW: [string, string][] = [
  ["お", "う"],
  ["こ", "く"],
  ["ご", "ぐ"],
  ["そ", "す"],
  ["と", "つ"],
  ["の", "ぬ"],
  ["ぼ", "ぶ"],
  ["も", "む"],
  ["ろ", "る"],
];

const MASU_TAILS = ["ます", "ました", "ません", "ませんでした", "ましょう", "まして", "ますか", "ませんか", "ましたか"];
const NAI_TAILS = ["ない", "なかった", "なくて", "ないで", "なければ", "なく", "なきゃ", "なくちゃ", "ないと", "なけりゃ", "ねば"];
const TAI_TAILS = ["たい", "たかった", "たくない", "たくて", "たければ", "たかったら"];
const CONNECT_TAILS = ["ながら", "やすい", "にくい", "すぎる", "すぎた", "なさい", "つつ"];

const RULES: Rule[] = [];
const add = (from: string, to: string, reason: string) => RULES.push({ from, to, reason });

// ---------- 1. ます形（五段：い段＋ます → う段；一段：ます → る） ----------
for (const [i, u] of I_ROW) for (const t of MASU_TAILS) add(i + t, u, "ます形");
for (const t of MASU_TAILS) add(t, "る", "ます形");
for (const [e, u] of E_ROW) for (const t of MASU_TAILS) add(e + t, u, "ます形"); // 書けます → 書く

// ---------- 2. ない形（五段：あ段＋ない → う段；一段：ない → る） ----------
for (const [a, u] of A_ROW) for (const t of NAI_TAILS) add(a + t, u, "ない形");
for (const t of NAI_TAILS) add(t, "る", "ない形");
for (const [e, u] of E_ROW) for (const t of NAI_TAILS) add(e + t, u, "ない形"); // 書けない → 書く

// ---------- 3. たい・ながら・やすい 等（五段：い段＋接尾 → う段；一段：接尾 → る） ----------
for (const [i, u] of I_ROW) for (const t of [...TAI_TAILS, ...CONNECT_TAILS]) add(i + t, u, "接続形");
for (const t of [...TAI_TAILS, ...CONNECT_TAILS]) add(t, "る", "接続形");

// ---------- 4. 受身・使役・可能・仮定（五段：あ段＋れる/せる、え段＋ば/る） ----------
for (const [a, u] of A_ROW) {
  add(a + "れる", u, "受身形");
  add(a + "せる", u, "使役形");
}
for (const [e, u] of E_ROW) {
  add(e + "ば", u, "仮定形");
  add(e + "る", u, "可能形");
}
add("せられる", "せる", "使役受身"); // 書かせられる → 書かせる → 書く

// ---------- 5. て形 / た形 的音便 ----------
for (const t of ["う", "つ", "る"]) {
  add("って", t, "て形");
  add("った", t, "た形");
}
for (const t of ["む", "ぶ", "ぬ"]) {
  add("んで", t, "て形");
  add("んだ", t, "た形");
}
add("いて", "く", "て形");
add("いた", "く", "た形");
add("いで", "ぐ", "て形");
add("いだ", "ぐ", "た形");
add("して", "す", "て形");
add("した", "す", "た形");
add("行って", "行く", "て形"); // 行く 是唯一促音便的五段动词
add("行った", "行く", "た形");
add("いって", "いく", "て形");
add("いった", "いく", "た形");

// ---------- 6. 意志形（お段＋う → う段；一段：よう → る） ----------
for (const [o, u] of O_ROW) add(o + "う", u, "意志形");
add("よう", "る", "意志形");

// ---------- 7. 一段动词的通用词尾（剥掉词尾直接还原成「词干 + る」） ----------
for (const t of ["て", "た", "れば", "られる", "させる", "れる", "せる"]) add(t, "る", "一段活用");

// ---------- 8. する / 来る（不规则） ----------
add("します", "する", "する動詞");
add("しない", "する", "する動詞");
add("した", "する", "する動詞");
add("して", "する", "する動詞");
add("すれば", "する", "する動詞");
add("しろ", "する", "する動詞");
add("せよ", "する", "する動詞");
add("しよう", "する", "する動詞");
add("される", "する", "する動詞");
add("させる", "する", "する動詞");
add("できる", "する", "する動詞");
add("できます", "する", "する動詞");
add("できました", "する", "する動詞");
add("できない", "する", "する動詞");
add("できれば", "する", "する動詞");
add("こい", "来る", "来る");
add("来い", "来る", "来る");
add("こない", "来る", "来る");
add("きます", "来る", "来る");
add("きた", "来る", "来る");
add("きて", "来る", "来る");

// ---------- 9. い形容词 ----------
for (const [from, to] of [
  ["くない", "い"],
  ["くなかった", "い"],
  ["くなくて", "い"],
  ["くて", "い"],
  ["かった", "い"],
  ["ければ", "い"],
  ["くありません", "い"],
  ["くありませんでした", "い"],
  ["くもない", "い"],
  ["く", "い"],
  ["すぎる", "い"],
]) {
  add(from, to, "形容词");
}

// ---------- 10. だ・です・である（形容动词 / 名词谓语） ----------
for (const t of ["です", "でした", "だった", "だ", "である", "ではない", "じゃない", "ではありません", "じゃありません", "じゃなかった", "ではなかった", "だろう", "でしょう", "みたい", "らしい", "らしく", "でしょうか", "ですか", "なんか"]) {
  add(t, "", "です");
}
add("な", "", "な"); // 静かな → 静か（形容动词连体形）
add("んです", "", "です");
add("のだ", "", "です");
add("んだ", "", "です");

// ---------- 11. 补助动词 / 口语缩约（食べています → 食べて → 食べる；飲んじゃった → 飲んで → 飲む） ----------
for (const t of ["ています", "ていました", "ていて", "ていた", "ている", "てる", "てた", "てます", "ておく", "ておいた", "ておいて", "てしまう", "てしまった", "てしまって", "てみる", "てみた", "てみて", "てある", "てあげる", "てくれる", "てくださる", "てもらう"]) {
  add(t, "て", "て形");
}
// 撥音便・イ音便の動詞に付く「でいる / でいた」（読んでいる → 読んで → 読む）：剥完要留「で」，不能留「て」
for (const t of ["でいます", "でいました", "でいて", "でいた", "でいる", "でる", "でた", "でます"]) add(t, "で", "て形");
for (const t of ["ちゃう", "ちゃった", "ちゃって"]) add(t, "て", "て形");
for (const t of ["じゃう", "じゃった", "じゃって"]) add(t, "で", "て形");
add("ください", "", "依頼");
add("下さい", "", "依頼");

// ---------- 12. 常见句型后缀（なければならない → ない） ----------
for (const t of ["なければならない", "なければいけない", "なくてはいけない", "なくてはならない", "ないといけない", "ないとならない"]) {
  add(t, "ない", "句型");
}

/** 同一个词形的候选去重后最多保留这么多 */
const MAX_CANDIDATES = 80;
/** 最多剥几层（食べさせられませんでした → 食べる 需要 2~3 层） */
const MAX_DEPTH = 4;

/**
 * 从表层形反推辞书形候选（不含原词本身），按剥离层数从浅到深排序。
 * 返回的只是「可能的辞书形」，是否真词由调用方查词典判定。
 */
export function jaDeinflect(surface: string): JaCandidate[] {
  const start = surface.normalize("NFKC").trim();
  if (!start) return [];
  const best = new Map<string, JaCandidate>();
  const out: JaCandidate[] = [];
  const queue: JaCandidate[] = [{ form: start, depth: 0, reason: "" }];
  best.set(start, queue[0]);
  let head = 0;
  while (head < queue.length && out.length < MAX_CANDIDATES) {
    const cur = queue[head++];
    for (const r of RULES) {
      if (cur.form.length < r.from.length) continue;
      // 单字规则不能把整个词吃掉（「て」不能单独变成「る」）
      if (cur.form.length === r.from.length && r.from.length < 2) continue;
      if (!cur.form.endsWith(r.from)) continue;
      const form = cur.form.slice(0, cur.form.length - r.from.length) + r.to;
      if (!form || form === cur.form) continue;
      const prev = best.get(form);
      const depth = cur.depth + 1;
      if (prev && prev.depth <= depth) continue;
      const cand: JaCandidate = { form, depth, reason: r.reason };
      best.set(form, cand);
      if (form !== start) out.push(cand);
      if (depth < MAX_DEPTH) queue.push(cand);
    }
  }
  return out.sort((a, b) => a.depth - b.depth);
}

/** 单测 / 调试用：只要候选词形列表 */
export function jaDeinflectForms(surface: string): string[] {
  return jaDeinflect(surface).map((c) => c.form);
}