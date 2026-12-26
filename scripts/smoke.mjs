// 数据管道冒烟：把多语言核心逻辑 + 全部 Python 脚本语法 + 关键配置一次性过一遍。
// 不需要浏览器或词典数据，CI 与本地都能跑：npm run smoke
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { jaDeinflect, jaDeinflectForms } from "../src/lib/jaInflect.ts";
import { tokenizeWords } from "../src/lib/tokenize.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let checks = 0;
const ok = (name) => { checks++; console.log("  ✓", name); };

// 1) JSON 配置
for (const f of [
  "package.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/desktop.json",
]) {
  JSON.parse(readFileSync(path.join(root, f), "utf8"));
  ok(`JSON 有效：${f}`);
}

// 2) 日语去活用语料
for (const [surface, lemma] of [
  ["食べました", "食べる"],
  ["書けば", "書く"],
  ["話しちゃった", "話す"],
  ["食べさせられました", "食べる"],
  ["高くない", "高い"],
  ["静かです", "静か"],
]) {
  assert.ok(jaDeinflectForms(surface).includes(lemma), `${surface} → ${lemma}`);
  ok(`去活用：${surface} → ${lemma}`);
}

// 3) 分词
assert.equal(tokenizeWords("Don't stop.", "en").length, 2);
assert.ok(tokenizeWords("今日はいい天気ですね。", "ja").length >= 4);
ok("英语 / 日语分词");

// 3b) 去活用原因标签（查词卡片显示「活用形·ます形」等）
assert.equal(jaDeinflect("食べました")[0]?.reason, "ます形");
ok("去活用原因标签");

// 4) Python 脚本语法
const py = readdirSync(path.join(root, "scripts")).filter((f) => f.endsWith(".py"));
execFileSync("python", ["-m", "py_compile", ...py.map((f) => path.join(root, "scripts", f))], { cwd: root, stdio: "pipe" });
ok(`Python 脚本编译：${py.length} 个`);
execFileSync("python", ["-I", "scripts/test_trans_key.py"], { cwd: root, stdio: "pipe" });
ok("日语句子键（Python / TS 对齐）");

// 5) 本机试卷目录（有则校验）
const idx = path.join(root, "public/papers/index.json");
if (existsSync(idx)) {
  const arr = JSON.parse(readFileSync(idx, "utf8"));
  assert.ok(Array.isArray(arr));
  ok(`本机试卷目录：${arr.length} 套`);
}

console.log(`\n冒烟通过：${checks} 项`);
