# -*- coding: utf-8 -*-
"""生成「LinguaWay」自制的 JLPT N3 迷你样卷（原创内容，不是 JLPT 真题）。

产出（都在 public/papers/ 下，该目录不进版本库）：
  public/papers/pdf/jlpt-n3-sample.pdf          原卷（reportlab 画，嵌入系统日语字体）
  public/papers/pdf/jlpt-n3-sample.words.json   卷面词框（调 scripts/pdf_words_ja.py 生成）
  public/papers/jlpt-n3-sample.json             试卷 JSON（题目、选项、答案、解析、题号在卷面上的位置）

用法：
  python -I scripts/make_jlpt_sample.py            # 生成；已存在会覆盖
  npm run check:papers                             # 校验并入目录
依赖：reportlab（pip install reportlab）、pdfplumber、Node 18+、系统里有一套日语字体
（Windows 的 Yu Gothic / MS Gothic，macOS 的 Hiragino，Linux 的 Noto CJK；也可用环境变量 JLPT_SAMPLE_FONT 指定）。

试卷内容全部为自制示例：文字・語彙 4 题、文法 3 题、読解 2 题（一段短文）、聴解 2 题（样卷不含音频）。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
PAPERS = PUBLIC / "papers"
PDF_DIR = PAPERS / "pdf"
PID = "jlpt-n3-sample"

FONT_CANDIDATES = [
    os.environ.get("JLPT_SAMPLE_FONT"),
    r"C:\Windows\Fonts\YuGothR.ttc",
    r"C:\Windows\Fonts\msgothic.ttc",
    r"C:\Windows\Fonts\meiryo.ttc",
    "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf",
]

# ---------------------------------------------------------------------------
# 试卷内容（全部原创，示例用）
# ---------------------------------------------------------------------------
SECTIONS = [
    {
        "id": "s1",
        "part": "問題1",
        "kind": "moji",
        "title": "文字・語彙",
        "directions": "次の文の（　）に入れるのに最もよいものを、1・2・3・4から一つえらびなさい。",
        "groups": [
            {
                "id": "s1g1",
                "questions": [
                    {
                        "number": 1,
                        "stem": "彼女は毎朝、駅まで歩いて行く。",
                        "ask": "「歩いて」の読み方として最もよいものをえらびなさい。",
                        "options": ["あるいて", "はしって", "とおって", "まわって"],
                        "answer": 1,
                        "explanation": "「歩く」は「あるく」と読みます。「歩いて」は「あるいて」。",
                    },
                    {
                        "number": 2,
                        "stem": "先生の話を（　）聞いてください。",
                        "ask": "",
                        "options": ["しっかり", "ゆっくり", "はっきり", "そっくり"],
                        "answer": 1,
                        "explanation": "「しっかり聞く」は「よく注意して聞く」。",
                    },
                    {
                        "number": 3,
                        "stem": "うっかり皿を割ってしまった。",
                        "ask": "「割って」の読み方として最もよいものをえらびなさい。",
                        "options": ["わって", "かつて", "きって", "はって"],
                        "answer": 1,
                        "explanation": "「割る」は「わる」と読みます。「割って」は「わって」。",
                    },
                    {
                        "number": 4,
                        "stem": "この計画は見直しが必要だ。",
                        "ask": "「見直し」にいちばん近い意味のものをえらびなさい。",
                        "options": ["もう一度考え直すこと", "すぐに実行すること", "計画を中止すること", "みんなに報告すること"],
                        "answer": 1,
                        "explanation": "「見直し」は、もう一度見て考え直すこと。",
                    },
                ],
            }
        ],
    },
    {
        "id": "s2",
        "part": "問題2",
        "kind": "bunpo",
        "title": "文法",
        "directions": "次の文の（　）に入れるのに最もよいものを、1・2・3・4から一つえらびなさい。",
        "groups": [
            {
                "id": "s2g1",
                "questions": [
                    {
                        "number": 5,
                        "stem": "彼は三年間日本語を勉強し（　）、話すのがまだ苦手だ。",
                        "ask": "",
                        "options": ["ているが", "てから", "たあとで", "ているので"],
                        "answer": 1,
                        "explanation": "前後に逆接の関係があるので「ているが」が入る。",
                    },
                    {
                        "number": 6,
                        "stem": "もう少し早く家を出（　）、電車に間に合っただろう。",
                        "ask": "",
                        "options": ["れば", "ても", "たら", "なら"],
                        "answer": 3,
                        "explanation": "過去の仮定（〜だったら…たろう）なので「たら」。",
                    },
                    {
                        "number": 7,
                        "stem": "子供のころ、母がよく作ってくれた料理は、今でも私の（　）だ。",
                        "ask": "",
                        "options": ["自慢", "苦手", "迷惑", "遠慮"],
                        "answer": 1,
                        "explanation": "「私の自慢だ」＝ 誇りに思っているもの。",
                    },
                ],
            }
        ],
    },
    {
        "id": "s3",
        "part": "問題3",
        "kind": "dokkai",
        "title": "読解",
        "directions": "次の文章を読んで、あとの問いに答えなさい。",
        "groups": [
            {
                "id": "s3g1",
                "title": "短文",
                "passage": {
                    "paragraphs": [
                        "田中さんは毎日、少しずつ日本語の単語を覚えている。それを三年間続けた。",
                        "「一度にたくさん覚えようとすると、すぐに忘れてしまう。毎日少しずつでも続けることが大切だ」と田中さんは言う。",
                    ]
                },
                "questions": [
                    {
                        "number": 8,
                        "stem": "「それを三年間続けた」とあるが、「それ」は何を指すか。",
                        "ask": "",
                        "options": ["単語を覚えること", "三年間という時間", "日本語の勉強", "田中さんの友達"],
                        "answer": 1,
                        "explanation": "「それ」は直前の「毎日、少しずつ日本語の単語を覚えている」を指す。",
                    },
                    {
                        "number": 9,
                        "stem": "この文章で田中さんが最も言いたいことは何か。",
                        "ask": "",
                        "options": ["毎日続けることが大切だ", "単語は一度にたくさん覚えるべきだ", "三年間あれば何でもできる", "日本語の勉強は難しい"],
                        "answer": 1,
                        "explanation": "最後の引用が主張。「毎日少しずつでも続けることが大切だ」。",
                    },
                ],
            }
        ],
    },
    {
        "id": "s4",
        "part": "問題4",
        "kind": "choukai",
        "title": "聴解",
        "directions": "（本サンプルには音声がありません。設問と選択肢だけ確認できます。）",
        "groups": [
            {
                "id": "s4g1",
                "questions": [
                    {
                        "number": 10,
                        "stem": "男の人はこれから何をしますか。",
                        "ask": "",
                        "options": ["図書館へ行く", "家で勉強する", "友達に電話する", "本を返しに行く"],
                        "answer": 2,
                        "explanation": "（サンプルのため音声なし。答えは例示用です）",
                    },
                    {
                        "number": 11,
                        "stem": "女の人はどこで待っていますか。",
                        "ask": "",
                        "options": ["駅の前", "学校の入り口", "本屋の中", "公園のベンチ"],
                        "answer": 1,
                        "explanation": "（サンプルのため音声なし。答えは例示用です）",
                    },
                ],
            }
        ],
    },
]


# ---------------------------------------------------------------------------
# 排版
# ---------------------------------------------------------------------------
A4 = (595.28, 841.89)
LEFT = 62.0
RIGHT = 56.0
TEXT_W = A4[0] - LEFT - RIGHT
BODY = 10.5


class Sheet:
    def __init__(self, canvas, font):
        self.c = canvas
        self.font = font
        self.h = A4[1]
        self.page = 1
        self.y = 64.0
        self.anchors = {}
        self.qboxes = {}

    def new_page(self):
        self.c.showPage()
        self.page += 1
        self.y = 64.0
        self.c.setFont(self.font, BODY)

    def ensure(self, need):
        if self.y + need > self.h - 56:
            self.new_page()

    def width(self, text, size=BODY):
        from reportlab.pdfbase import pdfmetrics

        return pdfmetrics.stringWidth(text, self.font, size)

    def put(self, x, top, text, size=BODY):
        """在 (x, top) 画一行字，返回这行字的框 [x0, y0, x1, y1]（原点左上角）"""
        self.c.setFont(self.font, size)
        self.c.drawString(x, self.h - top - size * 0.86, text)
        return [round(x, 1), round(top, 1), round(x + self.width(text, size), 1), round(top + size, 1)]

    def para(self, text, x=LEFT, size=BODY, maxw=TEXT_W, indent=0.0, gap=4.0):
        """按字宽折行画一段，返回最后一行下方的 top"""
        x = x + indent
        line = ""
        for ch in text:
            if self.width(line + ch, size) > maxw and line:
                self.ensure(size * 1.5)
                self.put(x, self.y, line, size)
                self.y += size * 1.55
                line = ch
            else:
                line += ch
        if line:
            self.ensure(size * 1.5)
            self.put(x, self.y, line, size)
            self.y += size * 1.55
        self.y += gap
        return self.y

    def heading(self, text, size=13.5, gap=6.0):
        self.ensure(size * 2.2)
        self.y += 6
        box = self.put(LEFT, self.y, text, size)
        self.y += size * 1.6 + gap
        return box


def build_pdf(pdf_path: Path, font_path: str):
    from reportlab.pdfgen import canvas
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.lib.pagesizes import A4 as _A4  # noqa: F401

    sub = 0
    if "#" in font_path:
        font_path, sub = font_path.split("#", 1)
        sub = int(sub)
    pdfmetrics.registerFont(TTFont("JPSample", font_path, subfontIndex=sub))

    c = canvas.Canvas(str(pdf_path), pagesize=A4)
    c.setTitle("LinguaWay · JLPT N3 迷你样卷（自制示例）")
    c.setAuthor("LinguaWay")
    s = Sheet(c, "JPSample")

    # 卷头
    s.y = 60
    box = s.put(LEFT, s.y, "日本語能力試験 N3 練習用ミニ模擬テスト", 16)
    s.y += 26
    s.put(LEFT, s.y, "語之道・自作サンプル（JLPT の過去問ではありません。音声なし）", 9.5)
    s.y += 30

    for sec in SECTIONS:
        # 部分标题（anchor）
        s.ensure(110)
        anchor = s.heading(f"{sec['part']}  {sec['title']}")
        s.anchors[sec["id"]] = {"page": s.page, "box": anchor}
        s.para(sec.get("directions", ""), size=9.5, gap=8)

        for g in sec["groups"]:
            if g.get("title"):
                s.para(g["title"], size=11, gap=2)
            if g.get("passage"):
                for para in g["passage"]["paragraphs"]:
                    s.para(para, x=LEFT + 10, size=11, maxw=TEXT_W - 20, gap=6)
            for q in g["questions"]:
                s.ensure(84)
                label = f"{q['number']}."
                qbox = s.put(LEFT, s.y, label, BODY)
                s.qboxes[str(q["number"])] = {"page": s.page, "box": qbox}
                qx = LEFT + s.width(label + " ", BODY) + 2
                s.c.setFont("JPSample", BODY)
                s.c.drawString(qx, s.h - s.y - BODY * 0.86, q["stem"])
                s.y += BODY * 1.6
                if q.get("ask"):
                    s.para(q["ask"], x=LEFT + 14, size=BODY, maxw=TEXT_W - 18, gap=2)
                # 选项画成一行（过长就折行）
                opts = "　".join(f"{i + 1} {t}" for i, t in enumerate(q["options"]))
                s.para(opts, x=LEFT + 14, size=BODY, maxw=TEXT_W - 18, gap=10)

    s.put(LEFT, s.h - 42, "— 語之道・日本語学習・自作サンプル —", 9.0)
    c.save()
    return s


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    font = next((f for f in FONT_CANDIDATES if f and Path(f.split("#")[0]).exists()), None)
    if not font:
        sys.exit("找不到系统日语字体：请设置环境变量 JLPT_SAMPLE_FONT 指向一个 .ttf/.ttc 文件")

    PDF_DIR.mkdir(parents=True, exist_ok=True)
    pdf_path = PDF_DIR / f"{PID}.pdf"
    words_path = PDF_DIR / f"{PID}.words.json"
    paper_path = PAPERS / f"{PID}.json"

    sheet = build_pdf(pdf_path, font)

    # 词框：用日语卷面管道（pdfplumber + Node Intl.Segmenter）
    r = subprocess.run(
        [sys.executable, "-I", str(ROOT / "scripts" / "pdf_words_ja.py"), str(pdf_path), str(words_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    print(r.stdout.strip())
    if r.returncode != 0:
        sys.exit("pdf_words_ja.py 失败：" + (r.stderr or "")[:800])

    # 试卷 JSON
    paper = {
        "id": PID,
        "exam": "jlpt-n3",
        "year": 2026,
        "label": "示例",
        "sample": True,
        "title": "JLPT N3 迷你样卷（自制示例）",
        "note": "本卷为「LinguaWay」自制的日语样卷：原创内容、非 JLPT 真题；共 11 题（文字・語彙 4、文法 3、読解 2、聴解 2），不含听力音频，用于演示日语卷面与题型。",
        "durationMinutes": 30,
        "pdf": {"src": f"/papers/pdf/{PID}.pdf", "words": f"/papers/pdf/{PID}.words.json"},
        "sections": [],
    }
    for sec in SECTIONS:
        out_sec = {
            "id": sec["id"],
            "part": sec["part"],
            "kind": sec["kind"],
            "title": sec["title"],
            "directions": sec.get("directions", ""),
            "anchor": sheet.anchors[sec["id"]],
            "groups": [],
        }
        for g in sec["groups"]:
            out_g = {"id": g["id"], "questions": []}
            if g.get("title"):
                out_g["title"] = g["title"]
            if g.get("passage"):
                out_g["passage"] = g["passage"]
            for q in g["questions"]:
                out_g["questions"].append(
                    {
                        "id": f"q{q['number']}",
                        "number": q["number"],
                        "stem": q["stem"],
                        "options": [{"key": str(i + 1), "text": t} for i, t in enumerate(q["options"])],
                        "answer": str(q["answer"]),
                        "explanation": q.get("explanation", ""),
                        "page": sheet.qboxes[str(q["number"])]["page"],
                        "box": sheet.qboxes[str(q["number"])]["box"],
                    }
                )
            out_sec["groups"].append(out_g)
        paper["sections"].append(out_sec)

    paper_path.write_text(json.dumps(paper, ensure_ascii=False, indent=2) + "\n", "utf-8")
    print(f"写出 {paper_path}")
    print("接着运行：npm run check:papers")


if __name__ == "__main__":
    main()