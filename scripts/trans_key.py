"""句子译文层的键（与 src/lib/trans.ts + src/lib/lang.ts 的算法一一对应）。

    en（默认，与旧版逐字一致）：
      norm = text.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
    ja（日语，保留假名/汉字/长音符/々，去标点空白）：
      norm = text.normalize("NFKC").toLowerCase().replace(/[^\\p{Hiragana}\\p{Katakana}\\p{Han}a-z0-9ー々]+/g, "")

    key = FNV-1a 32 位（norm 的 UTF-8 字节），8 位小写十六进制。
    卷面句子来自 public/papers/pdf/<id>.words.json 的 pages[].s，听力句子来自
    试卷 JSON 的 audio.segments[].lines[].text，两边同一套键。

单测：python -I scripts/test_trans_key.py
"""
import re
import unicodedata

_NON_ALNUM = re.compile(r"[^a-z0-9]+")
# 与 lang.ts 的 JA_KANA_KANJI 对齐：保留假名/汉字/长音符 ー / 々 / 字母数字，其余全删（包括空格）
_NON_JA = re.compile("[^\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff\uf900-\ufaffa-z0-9ー々]+")
FNV_OFFSET = 0x811C9DC5
FNV_PRIME = 0x01000193


def trans_norm(text: str, lang: str = "en") -> str:
    t = unicodedata.normalize("NFKC", text or "").lower()
    if lang == "ja":
        return _NON_JA.sub("", t)
    return _NON_ALNUM.sub(" ", t).strip()


def fnv1a32(data: bytes) -> int:
    h = FNV_OFFSET
    for b in data:
        h ^= b
        h = (h * FNV_PRIME) & 0xFFFFFFFF
    return h


def trans_key(text: str, lang: str = "en") -> str:
    return format(fnv1a32(trans_norm(text, lang).encode("utf-8")), "08x")


if __name__ == "__main__":
    import sys
    lang = "ja" if "--ja" in sys.argv[1:] else "en"
    for arg in [a for a in sys.argv[1:] if a != "--ja"] or ["Hello,  World!"]:
        print(trans_key(arg, lang), trans_norm(arg, lang))
