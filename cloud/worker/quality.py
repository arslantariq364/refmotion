"""Footage screening: reject stretches of a clip that would look wrong under our own captions.

Two checks, both on small sampled frames and both optional (if a model is unavailable the clip is
simply left as it was):

* burned-in text - titles, subtitles, watermarks and signs baked into amateur uploads (OCR),
* empty scenery  - stretches where no animal is visible, when the animal detector demonstrably
  works for this subject (a clip where it never fires, e.g. an axolotl, is not judged by it).
"""
from __future__ import annotations

import subprocess
import time

import numpy as np

from common import ffmpeg, log

OCR_W = 640                  # frames are shown to the OCR at this width
MIN_CONF = 0.80              # per-line recognition confidence
MIN_LETTERS = 3              # ignore specks like "i" or "-"
MIN_HEIGHT = 0.03            # text line must be at least this tall (fraction of frame height)
BUDGET_SEC = 100.0           # total time all per-span checks may take in one job

_ocr = None
_ocr_failed = False
_deadline: float | None = None


def _load_ocr():
    global _ocr, _ocr_failed
    if _ocr is not None or _ocr_failed:
        return _ocr
    try:
        from rapidocr_onnxruntime import RapidOCR
        _ocr = RapidOCR()
    except Exception as e:                       # missing package or model: carry on without the check
        _ocr_failed = True
        log(f"quality: text detector unavailable ({type(e).__name__}); not screening for burned-in text")
    return _ocr


def _grab(path: str, start: float, dur: float, n: int, is_photo: bool) -> list[np.ndarray]:
    """n BGR frames spread over [start, start+dur], scaled to OCR_W wide."""
    vf = f"scale={OCR_W}:-2"
    cmd = [ffmpeg(), "-v", "error", "-threads", "2"]
    if is_photo:
        cmd += ["-i", path, "-vf", vf, "-frames:v", "1"]
        n = 1
    else:
        cmd += ["-ss", f"{start:.3f}", "-t", f"{max(dur, 0.5):.3f}", "-i", path,
                "-vf", f"fps={max(0.5, n / max(dur, 0.5)):.3f},{vf}", "-frames:v", str(n)]
    cmd += ["-f", "image2pipe", "-vcodec", "png", "-"]
    try:
        raw = subprocess.run(cmd, capture_output=True, timeout=60).stdout
    except subprocess.TimeoutExpired:
        return []
    out, sig = [], b"\x89PNG\r\n\x1a\n"
    parts = raw.split(sig)[1:]
    if not parts:
        return []
    import io

    from PIL import Image
    for p in parts:
        try:
            out.append(np.array(Image.open(io.BytesIO(sig + p)).convert("RGB"))[:, :, ::-1].copy())
        except Exception:
            continue
    return out


def _has_text(frame: np.ndarray) -> list[str]:
    ocr = _load_ocr()
    if ocr is None:
        return []
    h = frame.shape[0]
    try:
        res, _ = ocr(frame)
    except Exception:
        return []
    found = []
    for box, text, conf in res or []:
        ys = [p[1] for p in box]
        letters = sum(c.isalpha() for c in text)
        if float(conf) >= MIN_CONF and letters >= MIN_LETTERS and (max(ys) - min(ys)) / h >= MIN_HEIGHT:
            found.append(text.strip())
    return found


def text_fraction(path: str, start: float, dur: float, n: int = 4, is_photo: bool = False) -> tuple[float, list[str]]:
    """Share of sampled frames that carry legible text, and what was read."""
    frames = _grab(path, start, dur, n, is_photo)
    if not frames or _load_ocr() is None:
        return 0.0, []
    hits = [_has_text(f) for f in frames]
    words = [w for h in hits for w in h]
    return sum(1 for h in hits if h) / len(frames), words


def screen(a, usable_end: float = 0.0) -> None:
    """Drop the stretches of `a` that show burned-in text or no animal; penalise or drop the clip
    when most of it is affected. Edits a.slots and a.score in place."""
    global _deadline
    if _deadline is None:
        _deadline = time.time() + BUDGET_SEC
    if a.kind == "photo":
        frac, words = text_fraction(a.path, 0, 0, 1, is_photo=True)
        if frac > 0:
            a.score -= 2.5
            log(f"quality: photo '{a.title[:40]}' has text in it ({words[:2]}); ranked low")
        return

    window = max(1.0, min(usable_end or a.duration, 40.0) - 1.0)
    frac, words = text_fraction(a.path, 0.5, window, 4)
    if frac >= 0.5:
        log(f"quality: '{a.title[:40]}' has text burned in ({words[:3]}); not used")
        a.slots = []
        return
    if frac > 0:
        a.score -= 1.5
        log(f"quality: '{a.title[:40]}' shows text in part of it ({words[:3]}); screening its stretches")

    import detect
    check_animal = detect.available() and a.seen >= 0.4
    kept, dropped_text, dropped_empty = [], 0, 0
    for s0, s1 in sorted(a.slots, key=lambda iv: iv[0] - iv[1]):
        if time.time() > _deadline:
            kept.append((s0, s1))                # out of time: leave the rest unchecked
            continue
        d = s1 - s0
        if text_fraction(a.path, s0, d, 2)[0] > 0:
            dropped_text += 1
        elif check_animal and detect.subject_box(a.path, s0, d, a.width, a.height, n=2) is None:
            dropped_empty += 1
        else:
            kept.append((s0, s1))
    if dropped_text or dropped_empty:
        log(f"quality: '{a.title[:40]}' dropped {dropped_text} stretch(es) with text and "
            f"{dropped_empty} with no animal; {len(kept)} kept")
    a.slots = sorted(kept)
