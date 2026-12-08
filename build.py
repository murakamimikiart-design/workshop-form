#!/usr/bin/env python3
"""src/index.src.html から index.html（ルビ付き）と audio/*.m4a（読み上げ音声）を作る。

使い方:  python3 build.py
  ⟦漢字|よみ⟧ → <ruby>漢字<rt>よみ</rt></ruby>、読み上げは「よみ」
  ⟦漢字|ルビ|よみ⟧ → ルビは「ルビ」、読み上げは「よみ」
  ⟪表示|よみ⟫ → 表示（ルビなし）、読み上げは「よみ」
音声は macOS の say（Kyoko）で作ります。文が変わったものだけ作り直します。
"""
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src" / "index.src.html"
OUT = ROOT / "index.html"
AUDIO = ROOT / "audio"
VOICE = "Kyoko (Enhanced)"
RATE = "165"  # 1分あたりの語数。小さいほどゆっくり

RUBY = re.compile(r"⟦([^⟦⟧|]+)\|([^⟦⟧|]+)(?:\|([^⟦⟧|]+))?⟧")
SAYONLY = re.compile(r"⟪([^⟪⟫|]+)\|([^⟪⟫|]+)⟫")

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
SKIP = {"button", "script", "style", "textarea", "select", "noscript"}
PAUSE_LONG = {"p", "li", "dd", "h1", "h2", "label", "div"}
PAUSE_SHORT = {"dt", "br"}


def to_html(src: str) -> str:
    src = RUBY.sub(r"<ruby>\1<rt>\2</rt></ruby>", src)
    return SAYONLY.sub(r"\1", src)


def to_reading(text: str) -> str:
    text = RUBY.sub(lambda m: m.group(3) or m.group(2), text)
    return SAYONLY.sub(r"\2", text)


class SpeakCollector(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []  # (tag, speak_id or None, skip)
        self.texts = {}

    def _active(self):
        sid, skip = None, False
        for _, s, k in self.stack:
            if s:
                sid = s
            if k:
                skip = True
        return sid, skip

    def _add(self, s):
        sid, skip = self._active()
        if sid and not skip:
            self.texts[sid] = self.texts.get(sid, "") + s

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "br":
            self._add("、")
        if tag in VOID:
            return
        if "badge" in (a.get("class") or "").split():
            self._add("、")
        skip = tag in SKIP or "nospeak" in (a.get("class") or "").split() or a.get("class") == "num"
        self.stack.append((tag, a.get("data-speak"), skip))

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if tag in PAUSE_LONG:
            self._add("。\n")
        elif tag in PAUSE_SHORT:
            self._add("、")
        while self.stack:
            t, _, _ = self.stack.pop()
            if t == tag:
                break

    def handle_data(self, data):
        self._add(data)


def clean(text: str) -> str:
    text = to_reading(text)
    text = text.replace("／", "、").replace("・", "、").replace("…", "")
    text = re.sub(r"[ \t　]+", " ", text)
    lines = []
    for line in text.split("\n"):
        line = line.strip(" 、")
        line = re.sub(r"[。、]{2,}", lambda m: "。" if "。" in m.group() else "、", line)
        line = re.sub(r"^。", "", line)
        if line and line != "。":
            lines.append(line)
    return "\n".join(lines)


def make_audio(sid: str, text: str):
    out = AUDIO / f"{sid}.m4a"
    with tempfile.TemporaryDirectory() as td:
        aiff = Path(td) / "a.aiff"
        txt = Path(td) / "a.txt"
        # 文と文のあいだに少し間を入れる
        txt.write_text(text.replace("\n", " [[slnc 350]] "), encoding="utf-8")
        subprocess.run(["say", "-v", VOICE, "-r", RATE, "-o", str(aiff), "-f", str(txt)], check=True)
        subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-c", "1", "-b", "48000", str(aiff), str(out)], check=True)


def main():
    src = SRC.read_text(encoding="utf-8")
    OUT.write_text(to_html(src), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")

    p = SpeakCollector()
    p.feed(src)
    texts = {k: clean(v) for k, v in p.texts.items()}

    AUDIO.mkdir(exist_ok=True)
    manifest_path = AUDIO / "manifest.json"
    manifest = json.loads(manifest_path.read_text("utf-8")) if manifest_path.exists() else {}
    used = set(re.findall(r'data-audio="([^"]+)"', src))
    missing = used - set(texts)
    if missing:
        sys.exit(f"読み上げる文が見つかりません: {sorted(missing)}")

    with open(AUDIO / "texts.txt", "w", encoding="utf-8") as f:
        for sid in sorted(texts):
            f.write(f"## {sid}\n{texts[sid]}\n\n")

    force = "--force" in sys.argv
    for sid, text in sorted(texts.items()):
        h = hashlib.sha1((VOICE + RATE + text).encode()).hexdigest()
        if not force and manifest.get(sid) == h and (AUDIO / f"{sid}.m4a").exists():
            continue
        print(f"audio: {sid}")
        make_audio(sid, text)
        manifest[sid] = h
    for old in AUDIO.glob("*.m4a"):
        if old.stem not in texts:
            old.unlink()
            manifest.pop(old.stem, None)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
