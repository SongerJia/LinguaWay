"""从 PDF 取日语卷面的词框（.words.json），供原卷视图点词查词、划句。

英语那套（scripts/pdf_words.py）靠「词间空格 + 词表」做动态规划切词；日语没有词间空格，
所以这里换一条路：pdfplumber 取每个字符的坐标 → 按基线聚成行 → 交给 Node 的 Intl.Segmenter
（和前端 src/lib/tokenize.ts 同一套 ICU 分词）→ 把词边界落回字符坐标得到词框。
带 --dict 时按词典把 ICU 切碎的活用形合并（持っ/て → 持って、出/かけ/た → 出かけた），
词典没构建就自动退回纯 ICU 分词。

输出格式与英语卷面完全一致：
  {"pages": [{"width": 595.3, "height": 841.9, "w": [[词, x0, y0, x1, y1, 句子号]], "s": [句子]}]}
坐标单位 PDF 点，原点左上角（与 pdfplumber 的 x0/top/bottom 一致）。

用法：
  python -I scripts/pdf_words_ja.py <input.pdf> <out.words.json>
  python -I scripts/pdf_words_ja.py <input.pdf> <out.words.json> --pages 1-2 --dict public/dict/ja

依赖：pdfplumber（pip install pdfplumber）、Node 18+（Intl.Segmenter）。
局限：竖排（縦書き）暂不支持；ruby（注音）会被当成独立小字行，句子序号可能被它打断一处。
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEGMENT_HELPER = ROOT / "scripts" / "ja_segment.mjs"

# 句末标点：日语一句话以 。！？ 收尾（后面可能跟着引号/括号）
SENT_END = "。！？!?"
# 句末之后仍属于同一句的收尾符号
CLOSERS = "」』）)】〉》\"'”’"
# 「词」的判定：含文字、假名、汉字或数字就算（纯标点不进 w[]，只进句子文本）
WORDLIKE = re.compile(r"[\w]", re.UNICODE)
# 行首是这些开头的，算新的一条（题号「12.」、选项行「1 あるいて」、部分标题「問題1」）
NEW_BLOCK = re.compile(r"^\s*(?:\d{1,2}\s*[.．]|[1-9１-９]\s+\S|問題\s*\d|第\s*\d+\s*問|Part\s+\d|Section\s+)")


def is_heading(text: str) -> bool:
    """短短一行、没有句读标点：标题（短文 / 問題1 文字・語彙 之类），单独成句"""
    t = text.strip()
    return 0 < len(t) <= 14 and not re.search(r"[。！？!?、，,]", t)


def load_pdfplumber():
    try:
        import pdfplumber  # type: ignore
    except Exception:  # pragma: no cover
        sys.exit("需要 pdfplumber：pip install pdfplumber")
    return pdfplumber


def chars_of(page):
    """一页里所有非空白字符（含坐标与字号）"""
    out = []
    for ch in page.chars:
        c = ch.get("text") or ""
        if not c.strip():
            continue
        h = max(0.1, float(ch["bottom"]) - float(ch["top"]))
        out.append({"c": c, "x0": float(ch["x0"]), "x1": float(ch["x1"]), "top": float(ch["top"]), "bottom": float(ch["bottom"]), "h": h})
    return out


def group_lines(chars):
    """按基线（top）聚成行，容差取行内字高的 0.45 倍；行内按 x 排序"""
    lines = []
    for ch in sorted(chars, key=lambda c: (c["top"], c["x0"])):
        for ln in lines:
            if abs(ln["top"] - ch["top"]) <= max(ln["h"], ch["h"]) * 0.45:
                ln["chars"].append(ch)
                break
        else:
            lines.append({"top": ch["top"], "h": ch["h"], "chars": [ch]})
    out = []
    for ln in sorted(lines, key=lambda l: l["top"]):
        cs = sorted(ln["chars"], key=lambda c: c["x0"])
        out.append({"top": ln["top"], "chars": cs, "text": "".join(c["c"] for c in cs)})
    return out


def segment_lines(texts, dict_dir: str | None):
    """调 Node：Intl.Segmenter 分词（可选词典合并）→ 每行 [[start, end], ...]（码点下标）"""
    node = shutil.which("node")
    if not node:
        sys.exit("找不到 node：日语分词要用 Node 的 Intl.Segmenter")
    cmd = [node, str(SEGMENT_HELPER)]
    if dict_dir:
        cmd += ["--dict", dict_dir]
    p = subprocess.run(cmd, input=json.dumps(texts, ensure_ascii=False).encode("utf-8"), capture_output=True)
    if p.returncode != 0:
        sys.exit("ja_segment.mjs 失败：" + p.stderr.decode("utf-8", "replace")[:800])
    return json.loads(p.stdout.decode("utf-8"))


def box_of(chars, a, b):
    """chars[a:b] 的并集框"""
    cs = chars[a:b]
    return (min(c["x0"] for c in cs), min(c["top"] for c in cs), max(c["x1"] for c in cs), max(c["bottom"] for c in cs))


def page_words(page, spans):
    """把一页的行 + 词跨度 → {width, height, w, s}"""
    lines = group_lines(chars_of(page))
    if not lines:
        return {"width": round(page.width, 1), "height": round(page.height, 1), "w": [], "s": []}
    seg = segment_lines([ln["text"] for ln in lines], spans["dict"])

    words, sentences = [], []
    cur = []          # 当前句子的词文本
    cur_words = []    # 当前句子里待确定句子号的词：[text, x0, y0, x1, y1]
    pending_close = False  # 刚遇到句末标点，等下看后面是不是收尾引号/括号

    def flush():
        nonlocal cur
        if not cur:
            return
        idx = len(sentences)
        sentences.append("".join(cur))
        for t, x0, y0, x1, y1 in cur_words:
            words.append([t, round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1), idx])
        cur = []
        cur_words.clear()

    for ln, toks in zip(lines, seg):
        chars = ln["chars"]
        heading = is_heading(ln["text"])
        if cur and (heading or NEW_BLOCK.match(ln["text"])):
            flush()
        for start, end in toks:
            text = "".join(chars[i]["c"] for i in range(start, end))
            if not text:
                continue
            if pending_close:
                if all(ch in CLOSERS for ch in text):
                    cur.append(text)
                    continue
                pending_close = False
                flush()
            cur.append(text)
            if WORDLIKE.search(text):
                x0, y0, x1, y1 = box_of(chars, start, end)
                cur_words.append((text, x0, y0, x1, y1))
            if text.rstrip()[-1:] in SENT_END:
                pending_close = True
        # 标题行单独成句（它后面紧跟正文，不能把正文粘在标题上）
        if heading:
            pending_close = False
            flush()
    if pending_close:
        flush()
    flush()
    return {
        "width": round(page.width, 1),
        "height": round(page.height, 1),
        "w": words,
        "s": sentences,
    }


def main(argv):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if len(argv) < 3:
        sys.exit("用法：python -I scripts/pdf_words_ja.py <input.pdf> <out.words.json> [--pages 1-2] [--dict public/dict/ja]")
    src, out = Path(argv[1]), Path(argv[2])
    pages_arg, dict_arg = None, None
    i = 3
    while i < len(argv):
        if argv[i] == "--pages" and i + 1 < len(argv):
            pages_arg = argv[i + 1]
            i += 2
        elif argv[i] == "--dict" and i + 1 < len(argv):
            dict_arg = argv[i + 1]
            i += 2
        else:
            sys.exit(f"不认识的参数：{argv[i]}")

    dict_dir = Path(dict_arg) if dict_arg else ROOT / "public" / "dict" / "ja"
    dict_dir = str(dict_dir) if (dict_dir / "meta.json").exists() else None

    pdfplumber = load_pdfplumber()
    out.parent.mkdir(parents=True, exist_ok=True)
    with pdfplumber.open(src) as pdf:
        total = len(pdf.pages)
        lo, hi = 1, total
        if pages_arg:
            m = re.fullmatch(r"(\d+)(?:-(\d+))?", pages_arg.strip())
            if not m:
                sys.exit("--pages 形如 1 或 1-3")
            lo = int(m.group(1))
            hi = int(m.group(2) or lo)
            lo, hi = max(1, lo), min(total, hi)
        spans = {"dict": dict_dir}
        pages = [page_words(pdf.pages[n - 1], spans) for n in range(lo, hi + 1)]

    payload = {"pages": pages}
    tmp = out.with_suffix(out.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), "utf-8")
    tmp.replace(out)
    w = sum(len(p["w"]) for p in pages)
    s = sum(len(p["s"]) for p in pages)
    print(f"写出 {out}：{len(pages)} 页，{w} 个词，{s} 句（词典合并：{'开' if dict_dir else '关'}）")


if __name__ == "__main__":
    main(sys.argv)