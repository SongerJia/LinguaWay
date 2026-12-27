# -*- coding: utf-8 -*-
"""生成一套「LinguaWay 英语原创示例卷」，可直接导入 App 体验全部核心功能。

产出（都在 public/papers/ 下，已 gitignore）：
  public/papers/en-demo-2026.json            试卷（5 种题型：听力/阅读/完形/翻译/写作，含解析、词汇、全文译文）
  public/papers/pdf/en-demo-2026.pdf         原卷 PDF（原创英文内容，非真题）
  public/papers/pdf/en-demo-2026.words.json  词级坐标（pdfplumber 字符坐标 → 词框 + 句子）
  public/papers/audio/en-demo-2026.wav       听力音频（Windows SAPI en-US 朗读，逐句时间轴与音频精确对齐）

可选：--flat-dir <目录> 再复制一份「平铺导入包」（JSON/PDF/words/WAV 同目录），
      在 App「真题训练 → 导入本地试卷」里选那个 .json 即可导入。

用法：
  python -I scripts/make_en_sample.py
  python -I scripts/make_en_sample.py --flat-dir "C:/Users/.../LinguaWay-英语示例"
依赖：reportlab、pdfplumber、Windows SAPI（英语语音；不可用时跳过音频）。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent.parent
PAPERS = ROOT / "public" / "papers"
ID = "en-demo-2026"
PAGE_W, PAGE_H = 595.3, 841.9

# ─────────────────────────────────────────────────────────────────────────────
# 听力台词（逐句，与 audio.segments[].lines[] 一一对应）
# ─────────────────────────────────────────────────────────────────────────────
SEG1_LINES = [
    ("directions", "Part One, Listening Comprehension. Listen to the following short talks and choose the best answer to each question."),
    ("transcript", "Good morning, everyone. Today we are going to talk about a simple habit that can change the way you learn: keeping a short journal every evening."),
    ("transcript", "Writing down three new words and one sentence from your reading takes only five minutes, but it helps your brain store the words in context."),
    ("question", "Question one. What does the speaker suggest doing every evening?"),
]
SEG2_LINES = [
    ("transcript", "Researchers found that students who reviewed their notes within twenty-four hours remembered about twice as many words as those who waited a week."),
    ("transcript", "So the best time to open your notebook is right after class, not the night before the test."),
    ("question", "Question two. According to the research, when is the best time to review notes?"),
]

# ─────────────────────────────────────────────────────────────────────────────
# 用 Windows SAPI 合成每句英语朗读 → 拼成一条 WAV + 精确逐句时间轴
# ─────────────────────────────────────────────────────────────────────────────
def make_audio(wav_path: Path):
    segs = [("s1a", "Talk One", SEG1_LINES), ("s1b", "Talk Two", SEG2_LINES)]
    if sys.platform != "win32":
        return None
    with tempfile.TemporaryDirectory(prefix="linguaway-en-demo-") as td:
        tmp = Path(td)
        ps_lines = [
            "Add-Type -AssemblyName System.Speech",
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer",
            "try { $s.SelectVoice('Microsoft Zira Desktop') } catch {}",
            "$s.Rate = -1",
        ]
        for i, (_seg, _label, lines) in enumerate(segs):
            for j, (_kind, text) in enumerate(lines):
                out = tmp / f"l{i}_{j}.wav"
                ps_lines.append(f"$s.SetOutputToWaveFile('{out.as_posix()}')")
                ps_lines.append(f"$s.Speak('{text.replace(chr(39), chr(39)*2)}')")
        ps_lines.append("$s.SetOutputToNull()")
        script = tmp / "gen.ps1"
        script.write_text("\n".join(ps_lines), "utf-8")
        r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)], capture_output=True, text=True)
        if r.returncode != 0 or not (tmp / "l0_0.wav").is_file():
            print("SAPI 合成跳过：", r.stderr[:200])
            return None

        all_lines = []
        cursor = 0.0
        for si, (seg_id, label, lines) in enumerate(segs):
            seg_start = cursor
            seg_lines = []
            for j, (kind, text) in enumerate(lines):
                with wave.open(str(tmp / f"l{si}_{j}.wav"), "rb") as w:
                    frames, rate, ch, sw = w.getnframes(), w.getframerate(), w.getnchannels(), w.getsampwidth()
                    if si == 0 and j == 0:
                        params = (ch, sw, rate)
                    raw = w.readframes(frames)
                dur = frames / rate
                seg_lines.append({"start": round(cursor, 2), "end": round(cursor + dur, 2), "text": text, "kind": kind})
                cursor += dur + 0.25
                if si == 0 and j == 0:
                    chunks = [raw]
                    silence = b"\x00" * (int(rate * 0.25) * ch * sw)
                else:
                    chunks.append(silence)
                    chunks.append(raw)
            all_lines.append({"id": seg_id, "label": label, "start": round(seg_start, 2), "end": round(cursor - 0.25, 2), "lines": seg_lines})
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(wav_path), "wb") as out:
            out.setparams((params[0], params[1], params[2], 0, "NONE", "not compressed"))
            for c in chunks:
                out.writeframes(c)
        return {"src": f"/papers/audio/{ID}.wav", "duration": round(cursor, 2), "segments": all_lines}

# ─────────────────────────────────────────────────────────────────────────────
# 用 reportlab 画原卷 PDF，同时记录题号/部分标题的精确 box（左上角原点）
# ─────────────────────────────────────────────────────────────────────────────
def top_y(y_rl: float, h: float = 14.0) -> float:
    """reportlab 左下原点 y → 卷面上左上角原点 top"""
    return PAGE_H - y_rl - h

def make_pdf(pdf_path: Path):
    from reportlab.pdfgen import canvas
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.pdfmetrics import stringWidth

    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(pdf_path), pagesize=(PAGE_W, PAGE_H))
    anchors: dict[str, list] = {}
    boxes: dict[int, list] = {}
    LEFT, RIGHT = 56.0, PAGE_W - 56.0

    def wrap(text: str, font: str, size: float, width: float) -> list[str]:
        words, lines, cur = text.split(), [], ""
        for w in words:
            t = (cur + " " + w).strip()
            if stringWidth(t, font, size) <= width:
                cur = t
            else:
                if cur:
                    lines.append(cur)
                cur = w
        if cur:
            lines.append(cur)
        return lines

    state = {"y": PAGE_H - 52}

    def heading(key: str, part: str, title: str):
        if state["y"] < 160:
            c.showPage()
            state["y"] = PAGE_H - 60
        y = state["y"]
        c.setFont("Helvetica-Bold", 13)
        c.drawString(LEFT, y, f"{part}  {title}")
        c.setLineWidth(0.6)
        c.line(LEFT, y - 5, RIGHT, y - 5)
        anchors[key] = {
            "page": c.getPageNumber(),
            "box": [
                LEFT, round(top_y(y, 15), 1),
                min(RIGHT, LEFT + stringWidth(f"{part}  {title}", "Helvetica-Bold", 13) + 8),
                round(PAGE_H - y + 2, 1),
            ],
        }
        state["y"] -= 24

    def para(text: str, size: float = 10.5, font: str = "Helvetica", indent: float = 0, gap: float = 4.5, lead: float = 15):
        for line in wrap(text, font, size, RIGHT - LEFT - indent):
            if state["y"] < 70:
                c.showPage()
                state["y"] = PAGE_H - 60
            c.setFont(font, size)
            c.drawString(LEFT + indent, state["y"], line)
            state["y"] -= lead
        state["y"] -= gap

    def question(number: int, stem: str, options: list[tuple[str, str]], two_lines: bool = False):
        if state["y"] < 120:
            c.showPage()
            state["y"] = PAGE_H - 60
        y = state["y"]
        c.setFont("Helvetica-Bold", 10.5)
        c.drawString(LEFT, y, f"{number}.")
        boxes[number] = [LEFT - 2, round(top_y(y, 13), 1), LEFT + 18, round(PAGE_H - y + 2, 1)]
        c.setFont("Helvetica", 10.5)
        stem_font = "STSong-Light" if re.search(r"[\u4e00-\u9fff]", stem) else "Helvetica"
        for line in wrap(stem, stem_font, 10.5, RIGHT - LEFT - 26):
            c.setFont(stem_font, 10.5)
            c.drawString(LEFT + 24, y, line)
            state["y"] -= 15
        state["y"] -= 2
        # 选项：一条一行或两行排布，位置也记进 box（点选项行旁可定位）
        if two_lines:
            for i in range(0, len(options), 2):
                part = "    ".join(f"{k}) {v}" for k, v in options[i:i + 2])
                c.setFont("Helvetica", 10)
                c.drawString(LEFT + 24, state["y"], part)
                state["y"] -= 15
        else:
            for k, v in options:
                c.setFont("Helvetica", 10)
                c.drawString(LEFT + 24, state["y"], f"{k}) {v}")
                state["y"] -= 15
        state["y"] -= 9

    # ── 页眉 ──
    c.setFont("Helvetica-Bold", 17)
    c.drawString(LEFT, state["y"], "LinguaWay English Practice · Sample Paper")
    state["y"] -= 20
    c.setFont("Helvetica", 9.5)
    c.setFillColorRGB(0.38, 0.42, 0.48)
    c.drawString(LEFT, state["y"], "Original teaching material for demonstrating LinguaWay. Not an official exam paper.")
    c.setFillColorRGB(0, 0, 0)
    state["y"] -= 30

    # ── Part I 听力 ──
    heading("s1", "Part I", "Listening Comprehension")
    para("Directions: You will hear two short talks. After each talk, choose the best answer to the question.", size=9.5, font="Helvetica-Oblique", gap=8)
    question(1, "What does the speaker suggest doing every evening?",
             [("A", "Reading a whole novel"), ("B", "Keeping a short journal"),
              ("C", "Listening to a podcast"), ("D", "Writing a long essay")], two_lines=True)
    question(2, "According to the research, when is the best time to review notes?",
             [("A", "Right after class"), ("B", "One week later"),
              ("C", "The night before a test"), ("D", "Early in the morning")], two_lines=True)

    # ── Part II 阅读 ──
    heading("s2", "Part II", "Reading Comprehension")
    para("Directions: Read the passage and choose the best answer to each question.", size=9.5, font="Helvetica-Oblique", gap=8)
    para("Many people believe that learning vocabulary means memorizing long lists of isolated words. In practice, words are much easier to remember when they appear in a meaningful sentence. When you read a short story and look up a new word in context, you also learn how it is used, what it collocates with, and which tone it carries. A notebook that records the original sentence beside the translation is therefore far more useful than a plain word list. Over time, these sentence-based notes become a personal dictionary built from your own reading.", size=10.5, gap=10)
    question(3, "What is the main idea of the passage?",
             [("A", "Word lists are the fastest way to learn."),
              ("B", "Learning words in sentences is more effective."),
              ("C", "Short stories are easier than textbooks."),
              ("D", "Translation should always be avoided.")])
    question(4, "What does the author suggest keeping in a notebook?",
             [("A", "Only the Chinese translation"),
              ("B", "A list of difficult grammar rules"),
              ("C", "The original sentence with its translation"),
              ("D", "One new word per page")])

    # ── Part III 完形 ──
    heading("s3", "Part III", "Cloze")
    para("Directions: Fill in each blank with the best choice.", size=9.5, font="Helvetica-Oblique", gap=8)
    para("Learning a language is like building a house. Every new word is a brick, {{5}} grammar gives the structure. If you only collect bricks, the house will never stand. Regular practice {{6}} the difference between knowing a word and using it well.", size=10.5, gap=10)
    question(5, "", [("A", "while"), ("B", "because"), ("C", "although"), ("D", "unless")], two_lines=True)
    question(6, "", [("A", "takes"), ("B", "makes"), ("C", "leaves"), ("D", "keeps")], two_lines=True)

    # ── Part IV 翻译 ──
    heading("s4", "Part IV", "Translation")
    para("Directions: Translate the following sentence into English.", size=9.5, font="Helvetica-Oblique", gap=8)
    question(7, "每天花五分钟复习生词，比考前突击更有效。", [])

    # ── Part V 写作 ──
    heading("s5", "Part V", "Writing")
    question(8, "Write a short paragraph (60-80 words) about how you plan to build a daily reading habit.", [])

    c.save()
    return anchors, boxes

# ─────────────────────────────────────────────────────────────────────────────
# 用 pdfplumber 生成英语词框 .words.json
# ─────────────────────────────────────────────────────────────────────────────
def make_words(pdf_path: Path, words_path: Path):
    import pdfplumber
    pages = []
    with pdfplumber.open(str(pdf_path)) as pdf:
        for page in pdf.pages:
            ws = page.extract_words(x_tolerance=2.5, y_tolerance=3, keep_blank_chars=False)
            lines = []
            for w in sorted(ws, key=lambda x: (round(x["top"], 1), x["x0"])):
                if lines and abs(lines[-1]["top"] - w["top"]) <= 3.0:
                    lines[-1]["words"].append(w)
                else:
                    lines.append({"top": w["top"], "words": [w]})
            words, sents, cur = [], [], []
            for ln in lines:
                ws_line = sorted(ln["words"], key=lambda x: x["x0"])
                idx = len(sents)
                parts = [w["text"] for w in ws_line]
                for w in ws_line:
                    words.append([w["text"], round(w["x0"], 1), round(w["top"], 1), round(w["x1"], 1), round(w["bottom"], 1), idx])
                if parts:
                    cur.extend(parts)
                    if re.search(r"[.!?。！？][\"']?$", parts[-1]):
                        sents.append(" ".join(cur))
                        cur = []
            if cur:
                sents.append(" ".join(cur))
            pages.append({"width": round(page.width, 1), "height": round(page.height, 1), "w": words, "s": sents})
    words_path.parent.mkdir(parents=True, exist_ok=True)
    words_path.write_text(json.dumps({"pages": pages}, ensure_ascii=False, separators=(",", ":")), "utf-8")
    return sum(len(p["w"]) for p in pages), sum(len(p["s"]) for p in pages)

# ─────────────────────────────────────────────────────────────────────────────
# 组装试卷 JSON
# ─────────────────────────────────────────────────────────────────────────────
def paper_json(anchors, boxes, audio):
    def q(number, stem, options, answer, explanation, page, vocab=None, translation=None, audio_segment=None):
        d = {
            "id": f"q{number}", "number": number, "stem": stem, "page": page,
            "box": boxes[number], "explanation": explanation,
        }
        if options:
            d["options"] = [{"key": k, "text": t} for k, t in options]
            d["answer"] = answer
        if vocab:
            d["vocab"] = [{"w": w, "zh": zh} for w, zh in vocab]
        if translation:
            d["translation"] = translation
        if audio_segment:
            d["audioSegment"] = audio_segment
        return d

    q1 = q(1, "What does the speaker suggest doing every evening?",
           [("A", "Reading a whole novel"), ("B", "Keeping a short journal"),
            ("C", "Listening to a podcast"), ("D", "Writing a long essay")],
           "B", "【定位】说话人说 “keeping a short journal every evening”。【排除】A/C/D 均未提及。选 B。",
           1, [{"w": "journal", "zh": "日记"}, {"w": "suggest", "zh": "建议"}], "说话人建议每天晚上记一篇简短日记。")
    q2 = q(2, "According to the research, when is the best time to review notes?",
           [("A", "Right after class"), ("B", "One week later"),
            ("C", "The night before a test"), ("D", "Early in the morning")],
           "A", "【定位】“the best time to open your notebook is right after class”。【排除】B 是对比对象，C 被明确否定。选 A。",
           1, [{"w": "review", "zh": "复习"}, {"w": "research", "zh": "研究"}], "研究表明，最佳复习时间是课后立即复习。")
    q3 = q(3, "What is the main idea of the passage?",
           [("A", "Word lists are the fastest way to learn."),
            ("B", "Learning words in sentences is more effective."),
            ("C", "Short stories are easier than textbooks."),
            ("D", "Translation should always be avoided.")],
           "B", "【主旨】全文主张在句子语境中学词比孤立背词表更有效，末句进一步总结。选 B。",
           1, [{"w": "isolated", "zh": "孤立的"}, {"w": "context", "zh": "语境"}, {"w": "collocate", "zh": "搭配"}],
           "很多人以为学词汇就是背长长的孤立词表。实际上，词出现在有意义的句子里时更容易记住……")
    q4 = q(4, "What does the author suggest keeping in a notebook?",
           [("A", "Only the Chinese translation"), ("B", "A list of difficult grammar rules"),
            ("C", "The original sentence with its translation"), ("D", "One new word per page")],
           "C", "【定位】“A notebook that records the original sentence beside the translation…”。选 C。",
           1, [{"w": "original", "zh": "原始的"}, {"w": "translation", "zh": "翻译"}], "作者建议把原句和译文一起记在笔记本里。")
    q5 = q(5, "", [("A", "while"), ("B", "because"), ("C", "although"), ("D", "unless")],
           "A", "【逻辑】前后两个分句是并列对照：“每个词是一块砖，而语法给出结构”，用 while 表对比。选 A。",
           1, [{"w": "structure", "zh": "结构"}], "每个新词是一块砖，而语法赋予房屋结构。")
    q6 = q(6, "", [("A", "takes"), ("B", "makes"), ("C", "leaves"), ("D", "keeps")],
           "B", "【搭配】make the difference 是固定搭配，意为“产生影响 / 起决定作用”。选 B。",
           2, [{"w": "practice", "zh": "练习"}], "定期练习决定了“认识一个词”和“用好一个词”的差别。")
    q7 = q(7, "每天花五分钟复习生词，比考前突击更有效。", [], None,
           "【参考译文】Spending five minutes a day reviewing new words is more effective than cramming before an exam.\n【要点】动名词作主语；more effective than 比较结构；cram 考前突击。", 2,
           [{"w": "cram", "zh": "突击备考"}], "Spending five minutes a day reviewing new words is more effective than cramming before an exam.")
    q8 = q(8, "Write a short paragraph (60-80 words) about how you plan to build a daily reading habit.", [], None,
           "【参考范文】I plan to read for fifteen minutes every evening after dinner. I will choose short articles that interest me and write down one new sentence with its translation in my notebook. On weekends, I will review the sentences I collected during the week. Small, regular steps are easier to keep than ambitious plans, and they will gradually turn reading into a natural habit.", 2,
           None, "我打算每天晚饭后读十五分钟，把好句和译文记下来，周末集中复习。")

    return {
        "id": ID, "exam": "cet4", "year": 2026, "month": 6, "set": 1,
        "title": "LinguaWay 英语原创示例卷", "label": "示例",
        "note": "原创教学示例（非真题），用于体验卷面点词、作答判分、听力精练、AI 助教、错题与统计。全部内容可自由修改。",
        "durationMinutes": 45,
        "pdf": {"src": f"/papers/pdf/{ID}.pdf", "words": f"/papers/pdf/{ID}.words.json"},
        **({"audio": audio} if audio else {}),
        "sections": [
            {
                "id": "s1", "part": "Part I", "title": "Listening Comprehension", "kind": "listening",
                "directions": "You will hear two short talks. After each talk, choose the best answer to the question.",
                "anchor": anchors["s1"],
                "groups": [
                    {"id": "g1", "audioSegment": "s1a", "anchor": {"page": 1, "box": [56.0, boxes[1][1] - 6, 300.0, boxes[1][3] + 6]}, "questions": [q1]},
                    {"id": "g2", "audioSegment": "s1b", "anchor": {"page": 1, "box": [56.0, boxes[2][1] - 6, 300.0, boxes[2][3] + 6]}, "questions": [q2]},
                ],
            },
            {
                "id": "s2", "part": "Part II", "title": "Reading Comprehension", "kind": "reading",
                "directions": "Read the passage and choose the best answer to each question.",
                "anchor": anchors["s2"],
                "groups": [{
                    "id": "g3",
                    "passage": {"paragraphs": ["Many people believe that learning vocabulary means memorizing long lists of isolated words. In practice, words are much easier to remember when they appear in a meaningful sentence. When you read a short story and look up a new word in context, you also learn how it is used, what it collocates with, and which tone it carries. A notebook that records the original sentence beside the translation is therefore far more useful than a plain word list. Over time, these sentence-based notes become a personal dictionary built from your own reading."],
                                "translation": "很多人以为学词汇就是背一长串孤立的单词。实际上，词出现在有意义的句子里时更容易记住。读短篇故事并在语境中查词时，你还顺带学会了它的用法、搭配和语气。因此，把原句和译文并排记下来的笔记本，远比干巴巴的单词表有用。日积月累，这些以句子为基础的笔记就成了由自己阅读建起来的个人词典。"},
                    "questions": [q3, q4],
                }],
            },
            {
                "id": "s3", "part": "Part III", "title": "Cloze", "kind": "cloze",
                "directions": "Fill in each blank with the best choice.",
                "anchor": anchors["s3"],
                "groups": [{
                    "id": "g4",
                    "passage": {"paragraphs": ["Learning a language is like building a house. Every new word is a brick, {{5}} grammar gives the structure. If you only collect bricks, the house will never stand. Regular practice {{6}} the difference between knowing a word and using it well."]},
                    "questions": [q5, q6],
                }],
            },
            {
                "id": "s4", "part": "Part IV", "title": "Translation", "kind": "translation",
                "anchor": anchors["s4"],
                "groups": [{"id": "g5", "questions": [q7]}],
            },
            {
                "id": "s5", "part": "Part V", "title": "Writing", "kind": "writing",
                "anchor": anchors["s5"],
                "groups": [{"id": "g6", "questions": [q8]}],
            },
        ],
    }

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--flat-dir", default=None, help="另存一份平铺导入包（JSON+PDF+words+WAV 同目录）")
    args = ap.parse_args()

    pdf = PAPERS / "pdf" / f"{ID}.pdf"
    words = PAPERS / "pdf" / f"{ID}.words.json"
    wav = PAPERS / "audio" / f"{ID}.wav"
    out = PAPERS / f"{ID}.json"

    anchors, boxes = make_pdf(pdf)
    wc, sc = make_words(pdf, words)
    audio = make_audio(wav)
    data = paper_json(anchors, boxes, audio)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    print(f"写出 {out}")
    print(f"写出 {pdf} / {words}：{wc} 词，{sc} 句")
    if audio:
        print(f"写出 {wav}：{audio['duration']} 秒，{len(audio['segments'])} 段，{sum(len(s['lines']) for s in audio['segments'])} 句时间轴")
    if args.flat_dir:
        flat = Path(args.flat_dir)
        flat.mkdir(parents=True, exist_ok=True)
        for f in [out, pdf, words] + ([wav] if audio else []):
            shutil.copy2(f, flat / f.name)
        print(f"平铺导入包：{flat}")

if __name__ == "__main__":
    main()
