// 静态 JSON 容错解析的单测：node --test src/lib/paperIndexParse.test.mjs
// 背景：Tauri 的 asset 协议找不到文件时会回退 index.html（200 + HTML 正文），
// 所以 JSON 解析必须按文本校验，不能用 status 或 content-type 判断。
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonArrayText, parseJsonText } from "./paperIndexParse.ts";

test("parseJsonText：正常 JSON 原样解析", () => {
  assert.deepEqual(parseJsonText('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonText(" [1, 2, 3]\n"), [1, 2, 3]);
  assert.equal(parseJsonText("123"), 123);
  assert.equal(parseJsonText("null"), null);
  assert.equal(parseJsonText('"text"'), "text");
});

test("parseJsonText：BOM 与首尾空白不影响解析", () => {
  assert.deepEqual(parseJsonText('\uFEFF[]'), []);
  assert.deepEqual(parseJsonText('\uFEFF {"x":true} '), { x: true });
});

test("parseJsonText：HTML 回退页、空串、非法 JSON 都返回 null 不抛错", () => {
  assert.equal(parseJsonText(""), null);
  assert.equal(parseJsonText("   \n\t "), null);
  assert.equal(parseJsonText("<!doctype html><html><body>app</body></html>"), null);
  assert.equal(parseJsonText("  \n  <!DOCTYPE html>"), null);
  assert.equal(parseJsonText("<html></html>"), null);
  assert.equal(parseJsonText("not json"), null);
  assert.equal(parseJsonText("{bad"), null);
  assert.equal(parseJsonText('{"a":'), null);
});

test("parseJsonText：字符串值以 < 开头但内容是合法 JSON 时仍按 JSON 解析", () => {
  // 只拦截“整段文本以 < 开头”的 HTML，不拦截 JSON 字符串值里的 '<'
  assert.equal(parseJsonText('"<b>"'), "<b>");
});

test("parseJsonArrayText：数组返回原数组，其余一律返回空数组", () => {
  assert.deepEqual(parseJsonArrayText('[{"id":"a"},{"id":"b"}]'), [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(parseJsonArrayText("\uFEFF[]"), []);
  assert.deepEqual(parseJsonArrayText('{"not":"array"}'), []);
  assert.deepEqual(parseJsonArrayText("123"), []);
  assert.deepEqual(parseJsonArrayText("null"), []);
  assert.deepEqual(parseJsonArrayText("<!doctype html><html></html>"), []);
  assert.deepEqual(parseJsonArrayText(""), []);
  assert.deepEqual(parseJsonArrayText("not json"), []);
});
