# -*- coding: utf-8 -*-
"""从日语试卷 PDF（横排、有文字层）+ 答案，生成「LinguaWay」试卷 JSON 与词框 .words.json。

定位：给「自己合法持有的日语卷子」用的命令行导入工具（对齐英语的 import_cet.py）。
不是 OCR：PDF 必须有文字层（扫描件请先 OCR）；按版式启发式识别「問題N 标题 / 题目编号. / 1 2 3 4 选项 / 読解短文」。
导入完请运行 `npm run check:papers` 校验并入目录。

用法：
  python -I scripts/import_jlpt.py 试卷.pdf --exam jlpt-n3 \
      --answers "1=2,2=1,3=4,4=1" \
      [--id jlpt-n3-2026-sample] [--title "JLPT N3 2026 自制样卷"] [--year 2026] [--label 导入] \
      [--out-dir public/papers] [--no-words] [--dry-run]

  --answers / --answers-file：
    "1=2" / "1 2" / "1:A" 都可以（每行一项）；选项值 1-4 或字母 A-D（A→1 … D→4）。
    不给答案也能导入（选择题没有 answer 就不能在交卷时判分，只提示）。
  --dry-run：只打印解析结果，不写文件。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))  # python -I 下也能 import 同目录的脚本
import pdf_words_ja as pwj  # noqa: E402  (chars_of / group_lines / load_pdfplumber)

KIND_KEYWORDS: list[tuple[str, str]] = [
    ("文字", "moji"),
    ("語彙", "moji"),
    ("語彙", "moji"),
    ("词汇", "moji"),
    ("文法", "bunpo"),
    ("语法", "bunpo"),
    ("読解", "dokkai"),
    ("阅读理解", "dokkai"),
    ("阅读", "dokkai"),
    ("聴解", "choukai"),
    ("聽解", "choukai"),
    ("听力", "choukai"),
]
KIND_NAMES = {"moji": "文字・語彙", "bunpo": "文法", "dokkai": "読解", "choukai": "聴解"}

HEADER_RE = re.compile(r"^(?:問題|問|大题|部分|Part)\s*(\d+)\s*(.*)$", re.I)
Q_RE = re.compile(r"^(?:問\s*)?(\d{1,3})\s*[.．、:：)）]\s*(.+)$")
Q_PAREN_RE = re.compile(r"^[（(](\d{1,3})[)）]\s*(.+)$")
OPT_RE = re.compile(r"(?:^|\s)([1-4])\s*(?:[.)、:]|\s)\s*")
LETTER_TO_KEY = {"A": "1", "B": "2", "C": "3", "D": "4"}
# 页脚 / 页码（不能当成上一行选项的续行）
FOOTER_RE = re.compile(r"^(?:[—\-―－]|第?\s*\d+\s*页|\d+\s*[/／]\s*\d+)")


def nfkc(s: str) -> str:
    return unicodedata.normalize("NFKC", s).strip()


def infer_kind(text: str) -> str | None:
    for kw, kind in KIND_KEYWORDS:
        if kw in text:
            return kind
    return None


def looks_direction(s: str) -> bool:
    if any(k in s for k in ("選びなさい", "えらびなさい", "答えなさい", "答えよ", "選べ", "なさい。")):
        return True
    return s.startswith(("次の", "つぎの", "以下", "下記"))


def is_short_title(s: str) -> bool:
    return 0 < len(s) <= 12 and not re.search(r"[。！？!?、,.：:]", s)


def parse_options(text: str, start: int = 1, min_count: int = 2) -> list[dict] | None:
    """识别一行选项：'1 あるいて 2 はしって 3 とおって 4 まわって'（NFKC 已把 ① 变成 1）。
    start / min_count 给「选项折行」用：下一行可能是 '4 日本語の勉強は難しい' 这种从第 4 个继续的。"""
    t = text.strip()
    ms = list(OPT_RE.finditer(t))
    if len(ms) < min_count:
        return None
    if t[: ms[0].start()].strip():
        return None  # 行首不是选项标记（前面还有正文）
    keys: list[str] = []
    texts: list[str] = []
    for i, m in enumerate(ms):
        end = ms[i + 1].start() if i + 1 < len(ms) else len(t)
        val = t[m.end() : end].strip(" 　")
        keys.append(m.group(1))
        texts.append(val)
    if len(set(keys)) != len(keys) or not all(texts):
        return None
    if sorted(keys) != [str(start + i) for i in range(len(keys))]:
        return None
    return [{"key": k, "text": v} for k, v in zip(keys, texts)]


def parse_answers(spec: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in re.split(r"[,;\s]+", spec.strip()):
        if not item:
            continue
        m = re.match(r"^(\d+)\s*[=:]?\s*([1-4A-Da-d])$", item)
        if not m:
            continue
        k = m.group(2).upper()
        out[str(int(m.group(1)))] = LETTER_TO_KEY.get(k, k)
    return out


def spaced_text(line, thresh: float = 0.22) -> str:
    """按字符间距还原空格（pdf 抽取时空白被吞了）：日本语选项行 '1 あるいて　2 はしって' 靠间隙切出选项标记。"""
    cs = line["chars"]
    if not cs:
        return ""
    out = [cs[0]["c"]]
    for i in range(1, len(cs)):
        gap = cs[i]["x0"] - cs[i - 1]["x1"]
        if gap > thresh * max(cs[i]["h"], cs[i - 1]["h"]):
            out.append(" ")
        out.append(cs[i]["c"])
    return "".join(out)


def box_of_chars(chars, start: int, end: int) -> list[float]:
    cs = chars[start:end]
    return [
        round(min(c["x0"] for c in cs), 1),
        round(min(c["top"] for c in cs), 1),
        round(max(c["x1"] for c in cs), 1),
        round(max(c["bottom"] for c in cs), 1),
    ]


def box_of_line(line) -> list[float]:
    cs = line["chars"]
    return box_of_chars(cs, 0, len(cs))


def parse_pdf(pdf_path: Path, answers: dict[str, str], notes: list[str]) -> list[dict]:
    pdfplumber = pwj.load_pdfplumber()
    sections: list[dict] = []
    used_qids: set[str] = set()
    cur_sec: dict | None = None
    cur_q: dict | None = None
    last_q: dict | None = None
    in_options = False
    pending_title: str | None = None
    pending_dirs: list[str] = []
    pending_paras: list[str] = []

    def new_group(sec: dict) -> dict:
        return {"id": f"{sec['id']}g1", "questions": []}

    def flush_pending(sec: dict, grp: dict):
        nonlocal pending_title, pending_dirs, pending_paras
        if pending_title and "title" not in grp:
            grp["title"] = pending_title
        if pending_dirs and not sec.get("directions"):
            sec["directions"] = "".join(pending_dirs)
        if pending_paras:
            paras: list[str] = []
            for p in pending_paras:
                if paras and not re.search(r"[。！？!?]$", paras[-1]):
                    paras[-1] += p
                else:
                    paras.append(p)
            if "passage" not in grp:
                grp["passage"] = {"paragraphs": paras}
        pending_title, pending_dirs, pending_paras = None, [], []

    with pdfplumber.open(pdf_path) as pdf:
        for pno, page in enumerate(pdf.pages, 1):
            lines = pwj.group_lines(pwj.chars_of(page))
            for line in lines:
                raw = line["text"].strip()
                if not raw:
                    continue
                t = nfkc(raw)

                # 1) 部分标题：問題1 文字・語彙
                hm = HEADER_RE.match(t)
                if hm:
                    rest = hm.group(2).strip()
                    kind = infer_kind(rest) or (infer_kind(t) if "問題" in rest else None)
                    if kind is None:
                        notes.append(f"第 {pno} 页「{t}」认不出科目，按 文字・語彙 处理（如不对请改 --kind 手改 JSON）")
                        kind = "moji"
                    sec = {
                        "id": f"s{len(sections) + 1}",
                        "part": f"問題{hm.group(1)}",
                        "kind": kind,
                        "title": rest or KIND_NAMES[kind],
                        "anchor": {"page": pno, "box": box_of_line(line)},
                        "groups": [],
                    }
                    sec["groups"].append(new_group(sec))
                    sections.append(sec)
                    notes.append(f"第 {pno} 页 {sec['part']} {sec['title']} → kind={kind}")
                    cur_sec, cur_q, last_q, in_options = sec, None, None, False
                    pending_title, pending_dirs, pending_paras = None, [], []
                    continue
                if cur_sec is None:
                    continue
                grp = cur_sec["groups"][0]

                # 2) 选项行（当前在某个题目里）
                if cur_q is not None:
                    opts = parse_options(nfkc(spaced_text(line)))
                    if opts:
                        cur_q["options"] = opts
                        last_q, in_options, cur_q = cur_q, True, None
                        continue

                # 3) 题号行
                qm = Q_RE.match(t) or Q_PAREN_RE.match(t)
                if qm and cur_sec is not None:
                    flush_pending(cur_sec, grp)
                    num = int(qm.group(1))
                    qid = f"q{num}"
                    if qid in used_qids:
                        n = 2
                        while f"q{num}-{n}" in used_qids:
                            n += 1
                        qid = f"q{num}-{n}"
                    used_qids.add(qid)
                    prefix_len = qm.start(2)
                    chars = line["chars"]
                    box = box_of_chars(chars, 0, max(1, min(prefix_len, len(chars))))
                    q = {
                        "id": qid,
                        "number": num,
                        "stem": qm.group(2).strip(),
                        "page": pno,
                        "box": box,
                    }
                    grp["questions"].append(q)
                    cur_q, last_q, in_options = q, None, False
                    continue

                # 4) 不是题号 / 选项：按状态决定归属
                if cur_q is not None:
                    cur_q["stem"] += t
                    continue
                if in_options and last_q and last_q.get("options") and not FOOTER_RE.match(t):
                    # 选项折行：下一行从下一个序号继续（如 "4 日本語の勉強は難しい"）
                    more = parse_options(nfkc(spaced_text(line)), start=len(last_q["options"]) + 1, min_count=1)
                    if more:
                        last_q["options"].extend(more)
                        continue
                    last_q["options"][-1]["text"] += t
                    continue
                if not grp["questions"]:
                    if is_short_title(t) and (cur_sec["kind"] in ("dokkai", "choukai") or not pending_title and not pending_dirs):
                        pending_title = pending_title or t
                        continue
                    if looks_direction(t) or not pending_dirs:
                        if looks_direction(t) or not any(looks_direction(x) for x in pending_dirs):
                            pending_dirs.append(t)
                            continue
                    pending_paras.append(t)

    # 抄答案
    if answers:
        for sec in sections:
            for grp in sec["groups"]:
                for q in grp["questions"]:
                    ans = answers.get(str(q["number"]))
                    if ans is None:
                        continue
                    keys = [o["key"] for o in q.get("options", [])]
                    if keys and ans not in keys:
                        notes.append(f"第 {q['number']} 题答案 {ans} 不在选项 {keys} 里，已忽略")
                        continue
                    q["answer"] = ans
    return sections


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="从日语试卷 PDF 生成LinguaWay试卷 JSON + 词框")
    ap.add_argument("pdf", help="试卷 PDF（横排、有文字层）")
    ap.add_argument("--exam", default="jlpt-n3", help="考试 id：jlpt-n1 … jlpt-n5")
    ap.add_argument("--id", dest="pid", default=None, help="试卷 id（默认 = PDF 文件名）")
    ap.add_argument("--title", default=None, help="试卷标题（默认 = 文件名）")
    ap.add_argument("--year", type=int, default=2026)
    ap.add_argument("--label", default="导入")
    ap.add_argument("--answers", default="")
    ap.add_argument("--answers-file", default=None)
    ap.add_argument("--out-dir", default=str(ROOT / "public" / "papers"))
    ap.add_argument("--no-words", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)

    pdf_src = Path(a.pdf).expanduser().resolve()
    if not pdf_src.is_file():
        sys.exit(f"找不到 PDF：{pdf_src}")
    pid = a.pid or pdf_src.stem
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", pid):
        sys.exit("--id 只用字母数字 . _ -（英文文件名）")
    if not a.exam.startswith("jlpt-"):
        sys.exit("--exam 要用 jlpt-n1 … jlpt-n5")

    ans_spec = a.answers
    if a.answers_file:
        ans_spec += "," + Path(a.answers_file).read_text("utf-8")
    answers = parse_answers(ans_spec)
    notes: list[str] = []
    sections = parse_pdf(pdf_src, answers, notes)

    qn = sum(len(g["questions"]) for s in sections for g in s["groups"])
    if not sections or qn == 0:
        sys.exit("没有解析出题目：检查 PDF 是否有文字层、题号是不是「1.」「（1）」这类写法")
    for s in sections:
        for g in s["groups"]:
            for q in g["questions"]:
                if not q.get("options"):
                    notes.append(f"第 {q['number']} 题没找到选项（一行 1 2 3 4 …）")
                elif "answer" not in q:
                    notes.append(f"第 {q['number']} 题没有答案（用 --answers 给）")

    paper = {
        "id": pid,
        "exam": a.exam,
        "year": a.year,
        "label": a.label,
        "title": a.title or pid,
        "note": "由 scripts/import_jlpt.py 从自有 PDF 导入；解析为启发式，入目录前请核对题干/选项/答案。",
        "pdf": {"src": f"/papers/pdf/{pid}.pdf", "words": f"/papers/pdf/{pid}.words.json"},
        "sections": sections,
    }
    for s in sections:
        s.setdefault("directions", "")

    print(f"解析：{len(sections)} 个部分、{qn} 题")
    for s in sections:
        print(f"  {s['part']}  {s['title']}  [{s['kind']}]  {len(s['groups'][0]['questions'])} 题"
              + (f"，短文 {len(s['groups'][0].get('passage', {}).get('paragraphs', []))} 段" if s['groups'][0].get('passage') else ""))
    for n in notes:
        print("  ·", n)
    if a.dry_run:
        print(json.dumps(paper, ensure_ascii=False, indent=2)[:4000])
        return

    out_dir = Path(a.out_dir)
    pdf_dir = out_dir / "pdf"
    pdf_dir.mkdir(parents=True, exist_ok=True)
    dst_pdf = pdf_dir / f"{pid}.pdf"
    if pdf_src != dst_pdf:
        shutil.copyfile(pdf_src, dst_pdf)
    json_path = out_dir / f"{pid}.json"
    json_path.write_text(json.dumps(paper, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print("写出", json_path)

    if not a.no_words:
        words_out = pdf_dir / f"{pid}.words.json"
        r = subprocess.run(
            [sys.executable, "-I", str(ROOT / "scripts" / "pdf_words_ja.py"), str(dst_pdf), str(words_out)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        print((r.stdout or "").strip())
        if r.returncode != 0:
            sys.exit("词框生成失败：" + (r.stderr or "")[:600])
    print("接着运行：npm run check:papers")


if __name__ == "__main__":
    main()