/**
 * 备份内容加密（可选）：把 exportBackup() 的 JSON 用「备份口令」加密后再写进 Git 仓库。
 * 格式：`yzenc:v1:<salt b64>:<iv b64>:<ciphertext b64>`（PBKDF2-SHA256 210000 次 → AES-256-GCM）。
 * 口令不写进密文 / 不进仓库（本机存系统凭据管理器，换机恢复时由用户输入）。
 * 纯 WebCrypto，浏览器和 Node 都能跑（单测在 Node 里跑）。
 */

export const ENC_PREFIX = "yzenc:v1:";
const ITERATIONS = 210_000;

export function isEncryptedBackup(text: string): boolean {
  return text.startsWith(ENC_PREFIX);
}

function toB64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt: salt as BufferSource, iterations: ITERATIONS, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** 把备份 JSON 加密成 `yzenc:v1:…` 文本 */
export async function encryptBackup(json: string, passphrase: string): Promise<string> {
  if (!passphrase) throw new Error("备份口令为空");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, new TextEncoder().encode(json)));
  return `${ENC_PREFIX}${toB64(salt)}:${toB64(iv)}:${toB64(ct)}`;
}

/** 解密 `yzenc:v1:…` 文本；口令不对 / 文件被改会抛错 */
export async function decryptBackup(text: string, passphrase: string): Promise<string> {
  if (!isEncryptedBackup(text)) throw new Error("这不是加密的备份");
  if (!passphrase) throw new Error("需要备份口令");
  const parts = text.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("加密备份格式不对");
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ct: Uint8Array;
  try {
    salt = fromB64(parts[0]);
    iv = fromB64(parts[1]);
    ct = fromB64(parts[2]);
  } catch {
    throw new Error("加密备份格式不对");
  }
  const key = await deriveKey(passphrase, salt);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, ct as BufferSource);
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("备份口令不对，或备份文件损坏");
  }
}