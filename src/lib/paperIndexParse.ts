/**
 * 把静态 JSON 响应当文本解析：Tauri 的 asset 协议在找不到文件时会回退到 index.html，
 * 而且 MIME 仍按请求路径（.json）推断成 application/json，前端看到的就是 200 + HTML 正文。
 * 这里统一做容错：去掉 BOM 与空白后，空串或 HTML（以 "<" 开头）都当没有数据；JSON 解析失败也返回 null，不抛错。
 */
export function parseJsonText<T>(text: string): T | null {
  let s = text;
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.trim();
  if (!s || s[0] === "<") return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

/** 试卷目录（/papers/index.json）等 JSON 数组的容错解析：不是 JSON 数组（含 HTML 回退页）就当没有数据 */
export function parseJsonArrayText<T = unknown>(text: string): T[] {
  const data = parseJsonText<unknown>(text);
  return Array.isArray(data) ? (data as T[]) : [];
}
