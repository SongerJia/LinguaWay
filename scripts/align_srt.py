# -*- coding: utf-8 -*-
"""从 SRT / VTT 字幕生成试卷听力逐句时间轴（audio.segments[].lines），英语与日语聴解通用。

日语听力（聴解）的音频对齐不能沿用 align_transcripts.py 的四六级版式（News Report One 等），
但现成的字幕 / 逐字稿通常是 SRT 或 WebVTT。本脚本把字幕按句末标点（。！？ / .!?）合并成句子，
保留每句的起止秒数，直接生成可粘贴进试卷 JSON 的 audio 字段，或原地合并进已有试卷。

用法：
  python -I scripts/align_srt.py 字幕.srt --out lines.json
  python -I scripts/align_srt.py 字幕.vtt --out lines.json --segment choukai1
  python -I scripts/align_srt.py 字幕.srt --paper public/papers/jlpt-n3-xxx.json --audio-src /audio/jlpt-n3-xxx.mp3

依赖：仅 Python 标准库。
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

TIME_RE = re.compile(r"(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})")
SENT_END = "。！？!?.\"”’」』）)"
CUE_SPLIT = re.compile(r"\n\s*\n")


def ts_to_sec(h: str, m: str, s: str, ms: str) -> float:
    return int(h) * 3600 + int(m) * 60 + int(s) + int(ms.ljust(3, "0")) / 1000


def parse_cues(text: str) -> list[dict]:
    """解析 SRT / WebVTT 的 cue：{start, end, text}"""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("\ufeff"):
        text = text[1:]
    if text.startswith("WEBVTT"):
        text = text.split("\n", 1)[1] if "\n" in text else ""
    cues = []
    for block in CUE_SPLIT.split(text):
        m = TIME_RE.search(block)
        if not m:
            continue
        start = ts_to_sec(*m.groups()[:4])
        end = ts_to_sec(*m.groups()[4:])
        body = block[m.end():].strip()
        # 去掉 WebVTT 的 cue 设置（如 align:start position:0%）
        body = "\n".join(l for l in body.splitlines() if not re.match(r"^(?:align|position|line|size):", l))
        body = re.sub(r"<[^>]+>", "", body)  # 去 VTT 标签
        body = re.sub(r"\s+", " ", body).strip()
        if body:
            cues.append({"start": start, "end": end, "text": body})
    return cues


def merge_sentences(cues: list[dict], max_gap: float = 1.2) -> list[dict]:
    """把相邻字幕合并成句子：遇到句末标点或停顿超过 max_gap 就断句"""
    out = []
    cur = None
    for c in cues:
        if cur is None or c["start"] - cur["end"] > max_gap or (cur["text"] and cur["text"][-1] in SENT_END):
            if cur:
                out.append(cur)
            cur = {"start": c["start"], "end": c["end"], "text": c["text"], "kind": "transcript"}
        else:
            cur["end"] = max(cur["end"], c["end"])
            cur["text"] += c["text"]
    if cur:
        out.append(cur)
    return out


def main(argv: list[str]) -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if len(argv) < 2:
        sys.exit(__doc__)
    src = Path(argv[1])
    out, paper, audio_src, segment = None, None, None, "listening"
    i = 2
    while i < len(argv):
        a = argv[i]
        if a == "--out" and i + 1 < len(argv):
            out = Path(argv[i + 1]); i += 2
        elif a == "--paper" and i + 1 < len(argv):
            paper = Path(argv[i + 1]); i += 2
        elif a == "--audio-src" and i + 1 < len(argv):
            audio_src = argv[i + 1]; i += 2
        elif a == "--segment" and i + 1 < len(argv):
            segment = argv[i + 1]; i += 2
        else:
            sys.exit(f"不认识的参数：{a}")
    cues = parse_cues(src.read_text("utf-8"))
    if not cues:
        sys.exit("没能从字幕里解析出带时间的台词（支持 SRT / WebVTT）")
    lines = merge_sentences(cues)
    seg = {"id": segment, "label": segment, "start": lines[0]["start"], "end": lines[-1]["end"], "lines": lines}
    audio = {"src": audio_src or f"/audio/{src.stem}.mp3", "duration": lines[-1]["end"], "segments": [seg]}

    if paper:
        d = json.loads(paper.read_text("utf-8"))
        old = d.get("audio") or {}
        src_audio = audio_src or old.get("src") or audio["src"]
        audio = {"src": src_audio, "duration": max(float(old.get("duration") or 0), lines[-1]["end"]), "segments": [seg]}
        d["audio"] = audio
        paper.write_text(json.dumps(d, ensure_ascii=False, indent=2), "utf-8")
        print(f"已合并 {len(lines)} 句到 {paper}（audio.segments[0] = {segment}）")
    if out:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(audio, ensure_ascii=False, indent=2), "utf-8")
        print(f"写出 {out}：{len(cues)} 条字幕 → {len(lines)} 句")
    if not paper and not out:
        print(json.dumps(audio, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main(sys.argv)
