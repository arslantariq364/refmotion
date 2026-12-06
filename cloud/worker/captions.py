"""Word-level caption timing (faster-whisper aligned to the script) and ASS subtitle generation."""
from __future__ import annotations

import difflib
import os
import re
from dataclasses import dataclass

from common import H, W, log, threads

FONT_NAME = "Montserrat ExtraBold"
FONT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "fonts", "Montserrat-ExtraBold.ttf")

# Safe areas for Shorts/Reels/TikTok: keep captions out of the bottom ~18% (description, audio
# ticker) and the right-hand button column, and the hook below the top status/search bar.
SAFE_W = 800                     # centred -> x in [140, 940]
CAPTION_Y = 1300                 # centre line of the caption block (lower-middle third)
CAPTION_BOTTOM = int(H * 0.82)   # nothing may be drawn below this
HOOK_Y = 560
ACCENT = "&H0030DCFF&"           # ASS is BGR: warm yellow #FFDC30
WHITE = "&H00FFFFFF&"

STYLES = {
    #            size  caps   max_words max_chars border
    "bold_pop": (118, True, 3, 14, 8),
    "karaoke":  (104, True, 4, 18, 7),
    "clean":    (82, False, 5, 26, 5),
}


@dataclass
class Word:
    text: str
    sent: int
    start: float = -1.0
    end: float = -1.0


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def script_words(sentences: list[str]) -> list[Word]:
    return [Word(tok, i) for i, s in enumerate(sentences) for tok in s.split() if re.search(r"\w", tok)]


def _proportional(words: list[Word], t0: float, t1: float) -> None:
    """Spread words across [t0, t1] by character length (punctuation gets a small pause)."""
    weights = [len(_norm(w.text)) + 1.5 + (2.0 if re.search(r"[,;:.!?]$", w.text) else 0.0) for w in words]
    total = sum(weights) or 1.0
    t = t0
    for w, wt in zip(words, weights):
        d = (t1 - t0) * wt / total
        w.start, w.end = t, t + d
        t += d


def whisper_words(wav: str, prompt: str) -> list[tuple[str, float, float]]:
    from faster_whisper import WhisperModel
    from voice import model_dir

    name = os.environ.get("WHISPER_MODEL") or "base.en"
    model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads(),
                         download_root=os.path.join(model_dir(), "whisper"))
    # Decode with ffmpeg ourselves (16 kHz mono float) instead of relying on faster-whisper's PyAV path.
    import subprocess

    import numpy as np
    from common import ffmpeg
    raw = subprocess.run([ffmpeg(), "-v", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"],
                         capture_output=True, timeout=120, check=True).stdout
    audio = np.frombuffer(raw, dtype=np.float32)
    segments, _ = model.transcribe(audio, language="en", beam_size=2, word_timestamps=True, vad_filter=False,
                                   condition_on_previous_text=False, initial_prompt=prompt[:600])
    out = [(w.word, float(w.start), float(w.end)) for seg in segments for w in (seg.words or [])]
    del model
    return out


def align(sentences: list[str], spans: list[tuple[float, float]], wav: str | None) -> list[Word]:
    """Script words with start/end times. The script is the ground truth for text; whisper only gives timing."""
    words = script_words(sentences)
    heard: list[tuple[str, float, float]] = []
    if wav:
        try:
            heard = whisper_words(wav, " ".join(sentences))
        except Exception as e:
            log(f"captions: whisper unavailable ({type(e).__name__}: {str(e)[:120]}); using proportional timing")
    matched = 0
    if heard:
        a = [_norm(w.text) for w in words]
        b = [_norm(h[0]) for h in heard]
        for blk in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
            for k in range(blk.size):
                w, (_, hs, he) = words[blk.a + k], heard[blk.b + k]
                s0, s1 = spans[w.sent]
                if not a[blk.a + k] or hs < s0 - 0.12 or he > s1 + 0.25 or he <= hs:
                    continue        # a timing outside the sentence's known window is a mis-alignment
                w.start, w.end = max(hs, s0), min(max(he, hs + 0.05), s1)
                matched += 1
    ratio = matched / max(1, len(words))
    log(f"captions: whisper heard {len(heard)} words, aligned {matched}/{len(words)} script words")
    use_whisper = ratio >= 0.6
    for si, (s0, s1) in enumerate(spans):
        sw = [w for w in words if w.sent == si]
        if not sw:
            continue
        if not use_whisper:
            _proportional(sw, s0, s1)
            continue
        # drop anchors that break monotonic order, then fill each unmatched run between its neighbours
        last = s0
        for w in sw:
            if w.start >= 0 and w.start < last - 0.02:
                w.start = w.end = -1.0
            elif w.start >= 0:
                last = w.end
        i = 0
        while i < len(sw):
            if sw[i].start >= 0:
                i += 1
                continue
            j = i
            while j < len(sw) and sw[j].start < 0:
                j += 1
            t0 = sw[i - 1].end if i > 0 else s0
            t1 = sw[j].start if j < len(sw) else s1
            if t1 - t0 < 0.06 * (j - i):          # no room: borrow from the sentence window
                t0, t1 = max(s0, t0 - 0.1 * (j - i)), min(s1, max(t1, t0 + 0.12 * (j - i)))
            _proportional(sw[i:j], t0, t1)
            i = j
        sw[0].start = min(sw[0].start, s0 + 0.08) if sw[0].start > s0 + 0.25 else sw[0].start
        sw[-1].end = max(sw[-1].end, min(s1, sw[-1].start + 0.15))
    # global clean-up: strictly increasing starts, ends never overlap the next word
    for i, w in enumerate(words):
        if i and w.start < words[i - 1].start + 0.04:
            w.start = words[i - 1].start + 0.04
        w.end = max(w.end, w.start + 0.06)
    for i in range(len(words) - 1):
        words[i].end = min(words[i].end, words[i + 1].start)
        if words[i].end < words[i].start + 0.03:
            words[i].end = words[i + 1].start
    return words


# ---------------------------------------------------------------- layout
class Measure:
    """Text width as libass will draw it (ASS font size is the line height, not the em size)."""

    def __init__(self):
        from PIL import ImageFont
        self._font = ImageFont.truetype(FONT_FILE, 1000)
        asc, desc = self._font.getmetrics()
        self._em_per_size = 1000.0 / (asc + desc)
        try:    # libass scales by the OS/2 winAscent + winDescent line height (verified by rendering)
            import struct
            with open(FONT_FILE, "rb") as f:
                d = f.read()
            upm = 1000
            for i in range(struct.unpack(">H", d[4:6])[0]):
                tag, _, off, _ = struct.unpack(">4sIII", d[12 + 16 * i: 28 + 16 * i])
                if tag == b"head":
                    upm = struct.unpack(">H", d[off + 18: off + 20])[0]
                elif tag == b"OS/2":
                    win_asc, win_desc = struct.unpack(">HH", d[off + 74: off + 78])
            self._em_per_size = upm / float(win_asc + win_desc)
        except Exception:
            pass

    def width(self, text: str, size: float) -> float:
        return self._font.getlength(text) / 1000.0 * size * self._em_per_size


def _display(tok: str, caps: bool) -> str:
    t = tok.strip().replace("{", "(").replace("}", ")").replace("\\", "/")
    t = re.sub(r"^[\"'“”‘(\[]+", "", t)
    t = re.sub(r"[\"“”)\]]+$", "", t)
    t = re.sub(r"[,;:.]+$", "", t) if not re.search(r"\.\.\.$", t) else t   # keep ? and !, drop commas/periods
    return t.upper() if caps else t


def group_words(words: list[Word], style: str) -> list[list[Word]]:
    _, caps, max_words, max_chars, _ = STYLES[style]
    groups: list[list[Word]] = []
    cur: list[Word] = []

    def flush():
        nonlocal cur
        if cur:
            groups.append(cur)
            cur = []
    for i, w in enumerate(words):
        if cur and (w.sent != cur[-1].sent
                    or len(cur) >= max_words
                    or len(" ".join(_display(x.text, caps) for x in cur + [w])) > max_chars
                    or w.start - cur[-1].end > 0.4):
            flush()
        cur.append(w)
        if re.search(r"[,;:.!?…—]$", w.text) and len(cur) >= 2:
            flush()
    flush()
    # no orphans: a lone last word of a sentence joins the previous group or takes a word from it
    out: list[list[Word]] = []
    for g in groups:
        if out and len(g) == 1 and out[-1][-1].sent == g[0].sent and g[0].start - out[-1][-1].end < 0.4:
            prev = out[-1]
            if len(prev) < max_words and len(" ".join(_display(x.text, caps) for x in prev + g)) <= max_chars + 6:
                prev.extend(g)
                continue
            if len(prev) >= 3:
                g.insert(0, prev.pop())
        out.append(g)
    return out


def _layout(texts: list[str], size: int, border: int, m: Measure) -> tuple[list[list[int]], int]:
    """Split a group's display words into 1-2 lines that fit SAFE_W; shrink the font if they still do not."""
    limit = SAFE_W - 2 * border
    one = m.width(" ".join(texts), size)
    lines = [list(range(len(texts)))]
    if one > limit and len(texts) > 1:
        best = min(range(1, len(texts)), key=lambda k: max(m.width(" ".join(texts[:k]), size),
                                                           m.width(" ".join(texts[k:]), size)))
        lines = [list(range(best)), list(range(best, len(texts)))]
    widest = max(m.width(" ".join(texts[i] for i in ln), size) for ln in lines)
    if widest > limit:
        size = max(36, int(size * limit / widest))
    return lines, size


def _ts(t: float) -> str:
    cs = max(0, int(round(t * 100)))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def _hook_events(hook: str, m: Measure, end: float) -> list[str]:
    text = re.sub(r"\s+", " ", (hook or "").strip()).replace("{", "(").replace("}", ")").replace("\\", "/").upper()
    toks = text.split()
    if not toks:
        return []
    size, max_w = 124, 860
    # wrap to <= 3 balanced lines
    best = None
    for n in (1, 2, 3):
        if n > len(toks):
            break
        target = len(text) / n
        lines, cur = [], []
        for i, t in enumerate(toks):
            cur.append(t)
            remaining_lines = n - len(lines) - 1
            if remaining_lines and len(" ".join(cur)) >= target - 2 and len(toks) - i - 1 >= remaining_lines:
                lines.append(" ".join(cur))
                cur = []
        if cur:
            lines.append(" ".join(cur))
        widest = max(m.width(ln, size) for ln in lines)
        fit = min(1.0, (max_w - 40) / widest)
        if best is None or fit * (1 - 0.04 * n) > best[0] * (1 - 0.04 * len(best[1])):
            best = (fit, lines)
        if fit >= 1.0:
            break
    fit, lines = best
    size = max(60, int(size * fit))
    line_h = size * 0.98
    box_w = min(W - 60, max(m.width(ln, size) for ln in lines) + 110)
    box_h = line_h * len(lines) + 84
    x0, y0 = (W - box_w) / 2, HOOK_Y - box_h / 2
    r = 36

    def rrect(x, y, w, h, r):
        return (f"m {x + r:.0f} {y:.0f} l {x + w - r:.0f} {y:.0f} b {x + w:.0f} {y:.0f} {x + w:.0f} {y:.0f} {x + w:.0f} {y + r:.0f} "
                f"l {x + w:.0f} {y + h - r:.0f} b {x + w:.0f} {y + h:.0f} {x + w:.0f} {y + h:.0f} {x + w - r:.0f} {y + h:.0f} "
                f"l {x + r:.0f} {y + h:.0f} b {x:.0f} {y + h:.0f} {x:.0f} {y + h:.0f} {x:.0f} {y + h - r:.0f} "
                f"l {x:.0f} {y + r:.0f} b {x:.0f} {y:.0f} {x:.0f} {y:.0f} {x + r:.0f} {y:.0f}")
    fad = r"\fad(90,260)"
    ev = [f"Dialogue: 5,{_ts(0)},{_ts(end)},Hook,,0,0,0,,{{\\an7\\pos(0,0){fad}\\bord0\\shad0\\blur2"
          f"\\1c&H101010&\\1a&H38&\\p1}}{rrect(x0, y0, box_w, box_h, r)}{{\\p0}}",
          f"Dialogue: 5,{_ts(0)},{_ts(end)},Hook,,0,0,0,,{{\\an7\\pos(0,0){fad}\\bord0\\shad0"
          f"\\1c{ACCENT}\\p1}}{rrect(x0, y0 + box_h - 12, box_w, 12, 6)}{{\\p0}}"]
    body = "\\N".join((f"{{\\1c{ACCENT}}}" if (i == len(lines) - 1 and len(lines) > 1) else "") + ln
                      for i, ln in enumerate(lines))
    ev.append(f"Dialogue: 6,{_ts(0)},{_ts(end)},Hook,,0,0,0,,{{\\an5\\pos({W // 2},{HOOK_Y - 4}){fad}\\fs{size}"
              f"\\fscx92\\fscy92\\t(0,120,\\fscx100\\fscy100)}}{body}")
    return ev


def build_ass(words: list[Word], style: str, hook: str, hook_end: float, total: float, path: str) -> dict:
    style = style if style in STYLES else "bold_pop"
    size, caps, _, _, border = STYLES[style]
    m = Measure()
    groups = group_words(words, style)
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,{FONT_NAME},{size},{WHITE},{WHITE},&H00101010&,&H96000000&,0,0,0,0,100,100,0,0,1,{border},0,5,140,140,0,1
Style: Hook,{FONT_NAME},104,{WHITE},{WHITE},&H00101010&,&H96000000&,0,0,0,0,100,100,0,0,1,5,0,5,60,60,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    ev = _hook_events(hook, m, min(hook_end, total))
    stats = {"groups": len(groups), "max_lines": 1, "min_font": size}
    for gi, g in enumerate(groups):
        texts = [_display(w.text, caps) or w.text for w in g]
        lines, fs = _layout(texts, size, border, m)
        stats["max_lines"], stats["min_font"] = max(stats["max_lines"], len(lines)), min(stats["min_font"], fs)
        start = max(0.0, g[0].start - 0.04)
        nxt = groups[gi + 1][0].start - 0.04 if gi + 1 < len(groups) else total
        end = min(nxt, g[-1].end + 0.30, total)
        if end - start < 0.12:
            end = min(total, start + 0.12)
        # keep two-line blocks inside the safe band
        block_h = fs * 0.95 * len(lines)
        y = min(CAPTION_Y, CAPTION_BOTTOM - block_h / 2 - border - 8)
        base = f"\\an5\\pos({W // 2},{y:.0f})\\fs{fs}"

        def render(active: int | None) -> str:
            out = []
            for ln in lines:
                parts = []
                for i in ln:
                    parts.append(f"{{\\1c{ACCENT}}}{texts[i]}{{\\1c{WHITE}}}" if i == active else texts[i])
                out.append(" ".join(parts))
            return "\\N".join(out)

        # soft shadow: a blurred, offset, outline-only copy under the crisp text
        glow = f"{{\\an5\\pos({W // 2},{y + 5:.0f})\\fs{fs}\\1a&HFF&\\3c&H000000&\\3a&H70&\\bord{border + 3}\\blur8}}"
        plain = "\\N".join(" ".join(texts[i] for i in ln) for ln in lines)
        ev.append(f"Dialogue: 1,{_ts(start)},{_ts(end)},Cap,,0,0,0,,{glow}{plain}")
        if style == "clean":
            ev.append(f"Dialogue: 2,{_ts(start)},{_ts(end)},Cap,,0,0,0,,{{{base}\\blur0.6\\fad(60,0)}}{plain}")
        elif style == "karaoke":
            parts, t = [], start
            for li, ln in enumerate(lines):
                seg = []
                for i in ln:
                    w_end = g[i + 1].start if i + 1 < len(g) else min(end, g[i].end)
                    lead = max(0, int(round((g[i].start - t) * 100)))
                    dur = max(1, int(round((w_end - max(t, g[i].start)) * 100)))
                    seg.append((f"{{\\k{lead}}}" if lead else "") + f"{{\\kf{dur}}}{texts[i]}")
                    t = max(t, g[i].start) + dur / 100
                parts.append(" ".join(seg))
            ev.append(f"Dialogue: 2,{_ts(start)},{_ts(end)},Cap,,0,0,0,,{{{base}\\blur0.6\\1c{ACCENT}\\2c{WHITE}}}"
                      + "\\N".join(parts))
        else:  # bold_pop: one event per spoken word, the active word in the accent colour
            for i, w in enumerate(g):
                s = start if i == 0 else g[i].start
                e = g[i + 1].start if i + 1 < len(g) else end
                if e - s < 0.02:
                    continue
                pop = "\\fscx86\\fscy86\\t(0,70,\\fscx105\\fscy105)\\t(70,140,\\fscx100\\fscy100)" if i == 0 else ""
                ev.append(f"Dialogue: 2,{_ts(s)},{_ts(e)},Cap,,0,0,0,,{{{base}\\blur0.6{pop}}}{render(i)}")
    with open(path, "w", encoding="utf-8") as f:
        f.write(head + "\n".join(ev) + "\n")
    return stats
