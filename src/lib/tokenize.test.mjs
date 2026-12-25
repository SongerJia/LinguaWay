import test from "node:test";
import assert from "node:assert/strict";
import { tokenizeWords, sentenceAt } from "./tokenize.ts";
import { setActiveLang } from "./lang.ts";

test("en tokenizeWords keeps the old word regex", () => {
  const toks = tokenizeWords("Don't stop, it's well-known.", "en");
  assert.deepEqual(
    toks.map((t) => t.word),
    ["Don't", "stop", "it's", "well-known"],
  );
  assert.equal(toks[0].index, 0);
  assert.equal(toks[1].index, 6);
});

test("en sentenceAt splits on sentence boundary + space and masks blanks", () => {
  const text = "First one. Second {{1}} here! Third?";
  const i = text.indexOf("here");
  assert.equal(sentenceAt(text, i, "en"), "Second ____ here!");
  assert.equal(sentenceAt(text, 0, "en"), "First one.");
});

test("ja tokenizeWords splits kana/kanji into words with offsets", () => {
  const text = "毎日少しずつ練習しましょう。";
  const toks = tokenizeWords(text, "ja");
  assert.ok(toks.length >= 4, `got ${toks.length} tokens: ${JSON.stringify(toks)}`);
  for (const t of toks) assert.equal(text.slice(t.index, t.index + t.word.length), t.word);
  assert.ok(toks.some((t) => t.word.includes("練習")));
});

test("ja sentenceAt splits without spaces after 。！？", () => {
  const text = "今日はいい天気ですね。明日も晴れるでしょうか？そうだといいです。";
  const i = text.indexOf("明日");
  assert.equal(sentenceAt(text, i, "ja"), "明日も晴れるでしょうか？");
  assert.equal(sentenceAt(text, 0, "ja"), "今日はいい天気ですね。");
});

test("ja sentenceAt keeps offsets stable when masking blanks", () => {
  const text = "私は{{1}}が好きです。彼も同じです。";
  const i = text.indexOf("好き");
  // {{1}} 是 5 个字符，等长占位后偏移不变
  assert.equal(sentenceAt(text, i, "ja"), "私は＿＿＿＿＿が好きです。");
  const j = text.indexOf("同じ");
  assert.equal(sentenceAt(text, j, "ja"), "彼も同じです。");
});

test("setActiveLang drives the default lang argument", () => {
  setActiveLang("ja");
  const toks = tokenizeWords("練習しましょう。");
  assert.ok(toks.some((t) => t.word === "練習"));
  setActiveLang("en");
});
