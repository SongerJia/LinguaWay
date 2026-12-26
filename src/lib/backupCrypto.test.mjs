// 备份加密单测：node --test src/lib/backupCrypto.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptBackup, encryptBackup, isEncryptedBackup, ENC_PREFIX } from "./backupCrypto.ts";

const sample = JSON.stringify({
  app: "yingyu-zhidao",
  version: 2,
  language: "ja",
  exportedAt: "2026-12-26T12:00:00.000Z",
  tables: { vocab: [{ w: "食べる", p: "たべる", t: "吃" }] },
});

test("加密 → 解密 往返一致，密文是 yzenc:v1: 前缀的 ASCII 文本", async () => {
  const enc = await encryptBackup(sample, "我的口令-abc");
  assert.ok(isEncryptedBackup(enc));
  assert.ok(enc.startsWith(ENC_PREFIX));
  assert.match(enc.slice(ENC_PREFIX.length), /^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!enc.includes("食べる")); // 明文不该出现在密文里
  assert.equal(await decryptBackup(enc, "我的口令-abc"), sample);
});

test("口令不对 / 密文被改 → 解密失败", async () => {
  const enc = await encryptBackup(sample, "right-pass");
  await assert.rejects(() => decryptBackup(enc, "wrong-pass"), /口令不对|损坏/);
  const tampered = enc.slice(0, -4) + (enc.endsWith("AAAA") ? "BBBB" : "AAAA");
  await assert.rejects(() => decryptBackup(tampered, "right-pass"));
  await assert.rejects(() => decryptBackup(sample, "right-pass"), /不是加密的备份/);
});

test("同一内容两次加密的密文不同（随机 salt / iv）", async () => {
  const a = await encryptBackup(sample, "p");
  const b = await encryptBackup(sample, "p");
  assert.notEqual(a, b);
  assert.equal(await decryptBackup(a, "p"), sample);
  assert.equal(await decryptBackup(b, "p"), sample);
});