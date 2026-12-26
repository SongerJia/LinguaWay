// 日语去活用单测：node --test src/lib/jaInflect.test.mjs
// 只测「候选里有没有想要的辞书形」——是否真词由词典判定，这里不依赖词典数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { jaDeinflect, jaDeinflectForms } from "./jaInflect.ts";

/** surface 的候选里应当出现 dict */
function expectCandidate(surface, dict) {
  const forms = jaDeinflectForms(surface);
  assert.ok(forms.includes(dict), `${surface} → 候选里没有 ${dict}；候选前 12 个：${forms.slice(0, 12).join(" / ")}`);
}

test("一段动词：ます・ない・て・た・ば・よう・受身・使役", () => {
  for (const s of ["食べます", "食べました", "食べない", "食べなかった", "食べて", "食べた", "食べれば", "食べよう", "食べられる", "食べさせる"]) {
    expectCandidate(s, "食べる");
  }
  expectCandidate("見ています", "見る");
  expectCandidate("見られます", "見る");
  expectCandidate("見れば", "見る");
});

test("一段动词：补助动词、请求、口语缩约、使役受身", () => {
  expectCandidate("食べています", "食べる");
  expectCandidate("食べてください", "食べる");
  expectCandidate("食べないでください", "食べる");
  expectCandidate("食べちゃった", "食べる");
  expectCandidate("食べさせられました", "食べる");
  expectCandidate("食べたかった", "食べる");
});

test("五段动词：ます・ない・て・た（音便）・仮定・可能・受身・使役・意志", () => {
  for (const s of ["書きます", "書きました", "書かない", "書けば", "書ける", "書かれる", "書かせる", "書いて", "書いた", "書こう"]) {
    expectCandidate(s, "書く");
  }
  expectCandidate("書けません", "書く");
  expectCandidate("書かせられました", "書く");
  expectCandidate("書かなければならない", "書く");
});

test("五段动词：各音便（買う・待つ・読む・飲む・話す・行く）", () => {
  for (const s of ["買います", "買わない", "買って", "買った", "買おう"]) expectCandidate(s, "買う");
  for (const s of ["待ちます", "待たない", "待って", "待った"]) expectCandidate(s, "待つ");
  for (const s of ["読んでいる", "読んだ", "読まない", "読みます"]) expectCandidate(s, "読む");
  expectCandidate("飲んじゃった", "飲む");
  for (const s of ["話します", "話して", "話した", "話さない", "話せる"]) expectCandidate(s, "話す");
  for (const s of ["行きます", "行って", "行った"]) expectCandidate(s, "行く");
});

test("する动词 与 来る", () => {
  for (const s of ["勉強します", "勉強しない", "勉強した", "勉強して", "勉強すれば", "勉強しよう", "勉強させられる"]) {
    expectCandidate(s, "勉強する");
  }
  for (const s of ["来ます", "来ない", "来た", "来て", "来れば", "来よう"]) expectCandidate(s, "来る");
});

test("い形容词 与 形容动词/名词谓语", () => {
  for (const s of ["高くない", "高かった", "高くて", "高ければ", "高すぎる"]) expectCandidate(s, "高い");
  for (const s of ["静かです", "静かだった", "静かじゃない", "静かな"]) expectCandidate(s, "静か");
});

test("候选按层数升序、不含原词本身、空串返回空", () => {
  const cands = jaDeinflect("食べました");
  assert.deepEqual([...cands].sort((a, b) => a.depth - b.depth), cands);
  assert.ok(!cands.some((c) => c.form === "食べました"));
  assert.deepEqual(jaDeinflect(""), []);
  assert.equal(cands[0].depth, 1);
});