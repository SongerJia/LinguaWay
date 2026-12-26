# -*- coding: utf-8 -*-
"""日语卷面句子译文层 public/papers/trans/<id>.json（键用 trans_key(..., lang="ja")，和前端 lang.ts 一致）。

句子范围：
  - 卷面句子：public/papers/pdf/<id>.words.json 的 pages[].s（由 pdf_words_ja.py 生成）
  - 听力原文：试卷 JSON 的 audio.segments[].lines[].text（指导语 / 题目行不收）
过滤掉「問題N」「次の文の…」「1 あるいて 2 はしって」这类标题、指令、选项行；不足 6 个日语字符的不收。
译文由外部 AI 写，脚本只管列句子、合并、校验、出文件；所有译文进总库 data/cache/trans/pool-ja.json，
按每套有哪些句子写出 trans/<id>.json。可反复跑。

用法（与英语版 build_trans.py 同构）：
  python -I scripts/build_trans_ja.py status [id ...]
  python -I scripts/build_trans_ja.py todo DIR [id ...] [--chunk 300] [--limit N]
        # 每行 "键<TAB>日语句子"，子代理写 DIR/NNN.out.json：{"键": "中文", ...}
  python -I scripts/build_trans_ja.py check DIR NNN
  python -I scripts/build_trans_ja.py merge DIR
  python -I scripts/build_trans_ja.py write [id ...]
  python -I scripts/build_trans_ja.py sample N [id ...]
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from trans_key import trans_key  # noqa: E402

PAPERS = ROOT / "public" / "papers"
TRANS_OUT = PAPERS / "trans"
POOL = ROOT / "data" / "cache" / "trans" / "pool-ja.json"

JA_CHAR = re.compile(r"[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]")
BOILER = [
    re.compile(r"^問題\s*\d"),
    re.compile(r"^第\s*\d+\s*問"),
    re.compile(r"^次の文の"),
    re.compile(r"^正しいものを"),
    re.compile(r"^もっともよいものを"),
    re.compile(r"^いちばん近い"),
    re.compile(r"^読み方として"),
    re.compile(r"^(?:[1-9１-９]\s*\S+){2,}"),  # 一整行选项
    re.compile(r"^音声がありません"),
    re.compile(r"語之道・自作サンプル|LinguaWay"),
    re.compile(r"^「.+」の(?:読み方|意味)として"),
    re.compile(r"（）に入れるのに"),
]


def jload(p: Path):
    try:
        return json.loads(p.read_text("utf-8"))
    except (OSError, ValueError):
        return None


def ja_len(t: str) -> int:
    return len(JA_CHAR.findall(t))


def wanted(text: str) -> bool:
    t = (text or "").strip()
    if ja_len(t) < 6 or any(b.search(t) for b in BOILER):
        return False
    return True


def catalog_ids() -> list[str]:
    idx = jload(PAPERS / "index.json")
    if not isinstance(idx, list):
        return []
    return sorted({p["id"] for p in idx if isinstance(p, dict) and isinstance(p.get("id"), str) and str(p.get("exam", "")).startswith("jlpt")})


def paper_sentences(pid: str) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    words = jload(PAPERS / "pdf" / f"{pid}.words.json") or {}
    for page in words.get("pages", []) if isinstance(words, dict) else []:
        for s in page.get("s", []):
            if wanted(s) and s not in seen:
                seen.add(s)
                out.append(s)
    paper = jload(PAPERS / f"{pid}.json") or {}
    for seg in (paper.get("audio") or {}).get("segments", []) if isinstance(paper, dict) else []:
        for line in seg.get("lines", []):
            t = line.get("text", "")
            if line.get("kind") not in ("directions", "cue", "question") and wanted(t) and t not in seen:
                seen.add(t)
                out.append(t)
    return out


def load_pool() -> dict[str, str]:
    d = jload(POOL)
    return d if isinstance(d, dict) else {}


def save_pool(pool: dict[str, str]):
    POOL.parent.mkdir(parents=True, exist_ok=True)
    POOL.write_text(json.dumps(pool, ensure_ascii=False, sort_keys=True, indent=1), "utf-8")


def check_zh(ja: str, zh: str) -> str | None:
    z = (zh or "").strip()
    if not z or len(z) < 2:
        return "译文为空或太短"
    if len(re.findall(r"[\u4e00-\u9fff]", z)) < 2:
        return "译文里没有足够的汉字"
    if z.strip() == ja.strip():
        return "译文和原文一样"
    if len(z) > max(120, len(ja) * 6):
        return "译文过长"
    return None


def cmd_status(ids: list[str]):
    pool = load_pool()
    for pid in ids or catalog_ids():
        sents = paper_sentences(pid)
        miss = [s for s in sents if trans_key(s, "ja") not in pool]
        print(f"{pid}: {len(sents)} 句，已有 {len(sents) - len(miss)}，缺 {len(miss)}")


def cmd_todo(out_dir: str, ids: list[str], chunk: int, limit: int):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    pool = load_pool()
    lines: list[str] = []
    for pid in ids or catalog_ids():
        for s in paper_sentences(pid):
            k = trans_key(s, "ja")
            if k not in pool:
                lines.append(f"{k}\t{s}")
    if limit:
        lines = lines[:limit]
    for i in range(0, len(lines), chunk):
        name = f"{i // chunk + 1:03d}"
        (out / f"{name}.in.txt").write_text("\n".join(lines[i : i + chunk]) + "\n", "utf-8")
    print(f"写出 {min((len(lines) + chunk - 1) // chunk, 999)} 个待译清单，共 {len(lines)} 句 → {out}")


def read_inputs(d: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for p in sorted(Path(d).glob("*.out.json")):
        obj = jload(p)
        if isinstance(obj, dict):
            out.update({str(k): str(v) for k, v in obj.items()})
    return out


def cmd_check(d: str, name: str):
    p = Path(d) / f"{name}.out.json"
    obj = jload(p)
    if not isinstance(obj, dict):
        sys.exit(f"读不到 {p}")
    known = {}
    for line in (Path(d) / f"{name}.in.txt").read_text("utf-8").splitlines():
        k, _, s = line.partition("\t")
        known[k] = s
    bad = 0
    for k, zh in obj.items():
        if k not in known:
            print(f"  ✗ {k}：不在待译清单里")
            bad += 1
        elif err := check_zh(known[k], str(zh)):
            print(f"  ✗ {k}：{err} — {known[k][:30]}")
            bad += 1
    print(f"校验 {p.name}：{len(obj)} 条，通过 {len(obj) - bad}，不通过 {bad}")


def cmd_merge(d: str):
    pool = load_pool()
    known = {}
    for inp in sorted(Path(d).glob("*.in.txt")):
        for line in inp.read_text("utf-8").splitlines():
            k, _, s = line.partition("\t")
            known[k] = s
    good = bad = 0
    for k, zh in read_inputs(d).items():
        if k not in known:
            bad += 1
        elif err := check_zh(known[k], zh):
            bad += 1
            print(f"  ✗ {k}：{err}")
        else:
            pool[k] = zh.strip()
            good += 1
    save_pool(pool)
    print(f"合并进总库 {POOL}：通过 {good}，不通过 {bad}")


def cmd_write(ids: list[str]):
    pool = load_pool()
    TRANS_OUT.mkdir(parents=True, exist_ok=True)
    n = 0
    for pid in ids or catalog_ids():
        sents = paper_sentences(pid)
        data = {trans_key(s, "ja"): pool[trans_key(s, "ja")] for s in sents if trans_key(s, "ja") in pool}
        if not data:
            continue
        (TRANS_OUT / f"{pid}.json").write_text(
            json.dumps({"id": pid, "by": "ai", "version": 1, "sentences": data}, ensure_ascii=False, indent=1), "utf-8"
        )
        n += 1
    print(f"写出 {n} 套日语译文层 → {TRANS_OUT}")


def cmd_sample(n: int, ids: list[str], seed: int | None):
    pool = load_pool()
    pairs = [(s, pool[trans_key(s, "ja")]) for pid in (ids or catalog_ids()) for s in paper_sentences(pid) if trans_key(s, "ja") in pool]
    rng = random.Random(seed)
    for s, zh in rng.sample(pairs, min(n, len(pairs))):
        print(f"{s}\n  → {zh}")


def main():
    ap = argparse.ArgumentParser(description="日语卷面句子译文层")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status").add_argument("ids", nargs="*")
    t = sub.add_parser("todo")
    t.add_argument("dir")
    t.add_argument("ids", nargs="*")
    t.add_argument("--chunk", type=int, default=300)
    t.add_argument("--limit", type=int, default=0)
    c = sub.add_parser("check")
    c.add_argument("dir")
    c.add_argument("name")
    m = sub.add_parser("merge")
    m.add_argument("dir")
    w = sub.add_parser("write")
    w.add_argument("ids", nargs="*")
    s = sub.add_parser("sample")
    s.add_argument("n", type=int)
    s.add_argument("ids", nargs="*")
    s.add_argument("--seed", type=int)
    a = ap.parse_args()
    if a.cmd == "status": cmd_status(a.ids)
    elif a.cmd == "todo": cmd_todo(a.dir, a.ids, a.chunk, a.limit)
    elif a.cmd == "check": cmd_check(a.dir, a.name)
    elif a.cmd == "merge": cmd_merge(a.dir)
    elif a.cmd == "write": cmd_write(a.ids)
    elif a.cmd == "sample": cmd_sample(a.n, a.ids, a.seed)


if __name__ == "__main__":
    main()
