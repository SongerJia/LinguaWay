// 多语言抽象层的单测：node --test src/lib/lang.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCENT_LANG,
  LANGS,
  activeProfile,
  defaultExamFor,
  normalizeAccent,
  normalizeLang,
  setActiveLang,
} from "./lang.ts";
import { sentenceKey } from "./trans.ts";
import { chooseVoice } from "./voice.ts";

test("英语规范化与改造前一致（只留小写字母数字、一个空格）", () => {
  setActiveLang("en");
  assert.equal(activeProfile().code, "en");
  assert.equal(activeProfile().normalizeSentence("Hello,  World!"), "hello world");
  assert.equal(sentenceKey("Hello,  World!"), "d58b3fa7");
});

test("日语规范化：保留假名汉字长音符，去掉标点空白", () => {
  setActiveLang("ja");
  assert.equal(activeProfile().normalizeSentence("今日は、いい天気ですね！"), "今日はいい天気ですね");
  assert.equal(activeProfile().normalizeSentence("ラーメン と ラーメン。"), "ラーメンとラーメン");
  assert.equal(activeProfile().normalizeWord(" 漢字。"), "漢字");
  setActiveLang("en");
});

test("日语词典分片按首字符码位每 512 一桶", () => {
  assert.equal(LANGS.ja.shardOf("あいう"), "ja-18");
  assert.equal(LANGS.ja.shardOf("漢字"), "ja-37");
  assert.equal(LANGS.en.shardOf("apple"), "a");
  assert.equal(LANGS.en.shardOf("1st"), "_");
});

test("语言归一化与默认考种", () => {
  assert.equal(normalizeLang("ja"), "ja");
  assert.equal(normalizeLang("xx"), "en");
  assert.equal(defaultExamFor("en"), "cet6");
  assert.equal(defaultExamFor("ja"), "jlpt-n3");
});

test("口音按语言分派：不属于该语言的口音回退到该语言第一个", () => {
  assert.equal(ACCENT_LANG.us, "en-US");
  assert.equal(ACCENT_LANG.uk, "en-GB");
  assert.equal(ACCENT_LANG.jp, "ja-JP");
  assert.equal(normalizeAccent("us", "ja"), "jp");
  assert.equal(normalizeAccent("jp", "en"), "us");
  assert.equal(normalizeAccent("uk", "en"), "uk");
});

test("日语音色：jp 口音只挑 ja-JP 语音，不拿英语语音读日语", () => {
  const ja = { voiceURI: "ja-1", name: "Haruka", lang: "ja-JP" };
  const en = { voiceURI: "us-1", name: "Zira", lang: "en-US" };
  assert.equal(chooseVoice([en, ja], null, "jp"), ja);
  assert.equal(chooseVoice([en], null, "jp"), undefined);
});

test("语言能力开关：日语没有词根/短语语料，也没有口语训练台", () => {
  assert.equal(LANGS.en.hasSpeaking, true);
  assert.equal(LANGS.ja.hasSpeaking, false);
  assert.equal(LANGS.ja.hasRoots, false);
});