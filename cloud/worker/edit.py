"""The edit: shot plan on sentence boundaries, per-shot render (cover crop + slow move + colour
match), final assembly with burned-in captions and mastered voice, and the thumbnail."""
from __future__ import annotations

import glob
import json
import math
import os
import re
import shutil
import subprocess
from dataclasses import dataclass

import numpy as np

from common import FPS, H, W, JobError, ffmpeg, log, probe, run, threads
import quality
from footage import SOFT_FOCUS, TIGHT_FIT, Asset, keyword_match

MAX_SHOT = 3.5
MIN_SHOT = 1.2
TAIL = 0.4
SS = 1.5                                   # supersampling for sub-pixel-smooth moves
TW, TH = int(W * SS), int(H * SS)
MUSIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "music")
FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "fonts")


@dataclass
class Shot:
    start_f: int
    end_f: int
    sent: int
    query: str
    asset: Asset | None = None
    src_start: float = 0.0
    move: int = 0

    @property
    def frames(self) -> int:
        return self.end_f - self.start_f

    @property
    def dur(self) -> float:
        return self.frames / FPS


# ---------------------------------------------------------------- shot plan
def plan_shots(spans, words, total: float, queries: list[str]) -> list[Shot]:
    """Cuts land just before each sentence starts; long sentences get extra cuts on word starts."""
    bounds = [0.0] + [max(0.0, s0 - 0.07) for s0, _ in spans[1:]] + [total]
    wins = [[bounds[i], bounds[i + 1], i] for i in range(len(spans))]
    # merge windows too short to be a shot of their own
    i = 0
    while i < len(wins) and len(wins) > 1:
        if wins[i][1] - wins[i][0] < MIN_SHOT:
            if i + 1 < len(wins):
                wins[i + 1][0] = wins[i][0]
                wins[i + 1][2] = wins[i][2] if (wins[i][1] - wins[i][0]) > 0.6 else wins[i + 1][2]
            else:
                wins[i - 1][1] = wins[i][1]
            wins.pop(i)
            continue
        i += 1
    cuts: list[tuple[float, int]] = []          # (time, sentence index of the shot starting there)
    for t0, t1, si in wins:
        d = t1 - t0
        n = max(1, math.ceil(d / MAX_SHOT - 1e-6))
        while n > 1 and d / n < MIN_SHOT:
            n -= 1
        inner: list[float] = []
        cands = [(w.start - 0.05, bool(i and re.search(r"[,;:.!?—]$", words[i - 1].text)), w.sent)
                 for i, w in enumerate(words) if t0 + MIN_SHOT <= w.start - 0.05 <= t1 - MIN_SHOT]
        for k in range(1, n):
            target = t0 + d * k / n
            ok = [c for c in cands if abs(c[0] - target) <= 0.7 and all(abs(c[0] - x) >= MIN_SHOT for x in inner)]
            inner.append(min(ok, key=lambda c: abs(c[0] - target) - (0.3 if c[1] else 0.0))[0] if ok else target)
        for t in [t0] + sorted(inner):
            sent = si
            for w in words:                       # which sentence is being spoken when this shot starts
                if w.start >= t - 0.1:
                    sent = w.sent
                    break
            cuts.append((t, sent))
    total_f = int(round(total * FPS))
    frames = [int(round(t * FPS)) for t, _ in cuts] + [total_f]
    shots = [Shot(frames[i], frames[i + 1], cuts[i][1], queries[min(cuts[i][1], len(queries) - 1)] if queries else "")
             for i in range(len(cuts)) if frames[i + 1] > frames[i]]
    return shots


# ---------------------------------------------------------------- source windows
def analyze(a: Asset, limit: float = 150.0) -> tuple[list[float], list[float]]:
    """One decode pass over a clip: its hard-cut timestamps (so a shot never straddles someone
    else's edit) and a sharpness reading every 2 s of the centre 9:16 crop (to avoid soft footage)."""
    sw, sh = 360, 640
    fc = (f"[0:v]split[a][b];[a]fps=8,scale=192:-2,select='gt(scene,0.32)',metadata=print:file=-[c];"
          f"[b]fps=0.5,crop=min(iw\\,ih*9/16):min(ih\\,iw*16/9),scale={sw}:{sh}:flags=area,format=gray[g]")
    raw_path = a.path + ".gray"
    try:
        p = subprocess.run(
            [ffmpeg(), "-hide_banner", "-nostats", "-v", "error", "-y", "-threads", str(threads()), "-t", str(limit),
             "-i", a.path, "-an", "-filter_complex", fc, "-map", "[c]", "-f", "null", "-",
             "-map", "[g]", "-f", "rawvideo", raw_path],
            capture_output=True, text=True, timeout=300, errors="replace")
        cuts = sorted(float(m) for m in re.findall(r"pts_time:([0-9.]+)", p.stdout))
        g = np.fromfile(raw_path, dtype=np.uint8)
        n = g.size // (sw * sh)
        g = g[: n * sw * sh].reshape(n, sh, sw).astype(np.float32)
        lap = g[:, 1:-1, 1:-1] * 4 - g[:, :-2, 1:-1] - g[:, 2:, 1:-1] - g[:, 1:-1, :-2] - g[:, 1:-1, 2:]
        sharp = [float(np.percentile(np.abs(f), 95)) for f in lap]
        if n:       # black bars baked into the source (letterboxed uploads) would show up in a cover crop
            band = max(8, sh // 16)
            top, bot, mid = g[:, :band].mean(axis=(1, 2)), g[:, -band:].mean(axis=(1, 2)), g[:, band:-band].mean(axis=(1, 2))
            if float(np.median(mid)) > 40 and (float(np.median(top)) < 14 or float(np.median(bot)) < 14) \
                    and (float(np.median(g[:, :band].std(axis=(1, 2)))) < 6 or float(np.median(g[:, -band:].std(axis=(1, 2)))) < 6):
                return cuts, [-1.0]
        return cuts, sharp
    except (subprocess.TimeoutExpired, ValueError, OSError):
        return [], []
    finally:
        if os.path.exists(raw_path):
            os.remove(raw_path)


SOFT = 2.5      # 95th-percentile Laplacian below this = badly out of focus (telephoto bokeh reads 4-12)


def _measure_fit(a: Asset, usable_end: float = 0.0) -> None:
    """Does the animal fit a vertical crop? Frame-filling landscape close-ups lose most of it at 9:16,
    so they are ranked far below clips (and photos) where the whole animal stays in frame."""
    try:
        import detect
        hit = detect.subject_box(a.path, 0.5, max(1.0, min(usable_end, 40.0) - 1.0), a.width, a.height,
                                 is_photo=a.kind == "photo", n=5)
    except Exception as e:
        log(f"edit: subject detection skipped ({type(e).__name__})")
        return
    if not hit:
        if detect.available():
            a.seen = 0.0
            a.score -= 1.0                   # no animal found in any sampled frame
        return
    _, _, seen, width = hit
    a.seen = seen
    crop_frac = min(1.0, (a.height * 9 / 16) / a.width)
    a.fit = min(1.0, max(0.2, crop_frac / max(0.05, width)))
    a.score += (0.5 * (a.fit - 0.6) + 0.15 * seen) if a.fit >= TIGHT_FIT else (-2.2 - 2.0 * (TIGHT_FIT - a.fit))


def build_slots(a: Asset) -> None:
    """Free source intervals (start, end): between the clip's own cuts, away from its edges, in focus."""
    a.analyzed = True
    if a.kind != "video":
        a.slots = [(0.0, 99.0)]
        _measure_fit(a)
        quality.screen(a)
        log(f"edit: photo '{a.title[:40]}' subject fit {a.fit:.2f}")
        return
    usable_end = min(a.duration, 150.0)
    cuts, sharp = analyze(a)
    if sharp == [-1.0]:
        log(f"edit: '{a.title[:40]}' has black bars baked in; not used")
        a.slots = []
        return
    a.cuts = [c for c in cuts if 0.3 < c < usable_end - 0.3]
    edges = [0.0] + a.cuts + [usable_end]
    spans = []
    for s0, s1 in zip(edges, edges[1:]):
        spans.append((s0 + (0.45 if s0 == 0.0 else 0.2), s1 - (0.45 if s1 == usable_end else 0.2)))
    for i, v in enumerate(sharp):            # cut soft stretches out of the usable spans
        if v >= SOFT:
            continue
        b0, b1 = i * 2.0 - 1.0, i * 2.0 + 1.0
        spans = [piece for (s0, s1) in spans for piece in ((s0, min(s1, b0)), (max(s0, b1), s1)) if piece[1] > piece[0]] \
            if any(s0 < b1 and s1 > b0 for s0, s1 in spans) else spans
    a.slots = [(s0, s1) for s0, s1 in spans if s1 - s0 >= MIN_SHOT + 0.1]
    _measure_fit(a, usable_end)
    quality.screen(a, usable_end)
    if not a.slots:
        return
    fit = a.fit
    if sharp:
        good = [v for v in sharp if v >= SOFT] or sharp
        med = float(np.median(good))
        a.sharp = med
        a.score += 0.5 * min(1.0, med / 40.0) - 0.25 - (2.0 if med < SOFT_FOCUS else 0.0)
        log(f"edit: '{a.title[:40]}' sharpness {med:.0f}, subject fit {fit:.2f}, {len(a.cuts)} cuts, "
            f"{sum(e - b for b, e in a.slots):.0f}s usable of {usable_end:.0f}s")


def _take(a: Asset, need: float):
    """Reserve `need` seconds from the asset's largest free interval. Returns the start or None."""
    if a.kind != "video":
        return 0.0 if a.slots else None
    fits = [iv for iv in a.slots if iv[1] - iv[0] >= need]
    if not fits:
        return None
    s0, s1 = max(fits, key=lambda iv: iv[1] - iv[0])
    a.slots.remove((s0, s1))
    # first use of a long take starts a third of the way in (past the camera settling); later uses pack tightly
    st = s0 + min((s1 - s0 - need) / 3, 4.0) if a.used == 0 else s0
    gap = 0.5
    if st - gap - s0 >= MIN_SHOT + 0.1:
        a.slots.append((s0, st - gap))
    if s1 - (st + need + gap) >= MIN_SHOT + 0.1:
        a.slots.append((st + need + gap, s1))
    return st


def assign(shots: list[Shot], assets: list[Asset], subject_tokens: set[str]) -> None:
    """Give every shot its own never-reused source window. Video first; strongest clip opens."""
    if not assets:
        raise JobError("No usable footage was available to edit.")
    for a in assets:
        if not a.analyzed:
            build_slots(a)
    log("edit: plan " + " ".join(f"{s.dur:.1f}" for s in shots) + " | free source seconds: "
        + ", ".join(f"{sum(e - b for b, e in a.slots):.0f}" if a.kind == "video" else "photo" for a in assets))
    prev: list[Asset] = []
    last: Shot | None = None
    for idx, sh in enumerate(shots):
        need = sh.dur + 0.1
        best, best_score = None, -1e9
        for a in assets:
            if not any(e - b >= need for b, e in a.slots):
                continue
            if a.kind == "photo" and a.used:
                continue
            if idx == 0:
                sc = a.score + (0.0 if a.kind == "video" else -2.0) + 0.3 * keyword_match(a, sh.query, subject_tokens) \
                    + (0.3 if len(a.cuts) == 0 else 0.0)
            else:
                sc = a.score + 0.9 * keyword_match(a, sh.query, subject_tokens) + (0.0 if a.kind == "video" else -0.7) \
                    - 0.55 * a.used - (1.5 if prev and prev[-1] is a else 0.0) - (0.4 if len(prev) > 1 and prev[-2] is a else 0.0)
            if sc > best_score:
                best, best_score = a, sc
        if best is not None:
            sh.src_start = _take(best, need)
            sh.asset = best
        else:
            # Out of fresh footage: reuse a photo with a different move, else hold the previous shot
            # longer (tail frames are frozen if its source runs out). A video window is never replayed.
            photos = sorted((a for a in assets if a.kind == "photo"), key=lambda a: (a.used, bool(prev) and a is prev[-1]))
            if photos:
                sh.asset, sh.src_start = photos[0], 0.0
            elif last is not None:
                log(f"edit: out of unused footage at {sh.start_f / FPS:.1f}s; holding the previous shot")
                last.end_f = sh.end_f
                sh.start_f = sh.end_f
                continue
            else:
                raise JobError("The footage found is too short to cover the narration.")
        sh.asset.used += 1
        sh.move = idx + sh.asset.used * 2
        prev.append(sh.asset)
        last = sh
    shots[:] = [s for s in shots if s.frames > 0]


# ---------------------------------------------------------------- per-shot render
def _stats(rgb: np.ndarray):
    x = rgb.astype(np.float32) / 255.0
    y = 0.2126 * x[..., 0] + 0.7152 * x[..., 1] + 0.0722 * x[..., 2]
    mx, mn = x.max(axis=-1), x.min(axis=-1)
    sat = float(((mx - mn) / (mx + 1e-3))[mx > 0.08].mean()) if (mx > 0.08).any() else 0.0
    lo, med, hi = (float(v) for v in np.percentile(y, [1.5, 50, 98.5]))
    return lo, med, hi, sat


def _grade(sample: np.ndarray | None) -> str:
    """Mild per-shot normalisation toward a common black/white point, mid-tone and saturation."""
    if sample is None or sample.size == 0:
        return "eq=contrast=1.04:saturation=1.08"
    lo, med, hi, sat = _stats(sample)
    b = min(0.10, 0.6 * max(0.0, lo - 0.02))
    wpt = 1.0 - min(0.14, 0.6 * max(0.0, 0.98 - hi))
    c = min(1.28, 1.03 / max(0.5, wpt - b))
    br = c * (0.5 - b) - 0.5
    med2 = min(0.95, max(0.05, (med - b) * c))
    g_full = math.log(med2) / math.log(0.44)
    g = min(1.22, max(0.9, 1.0 + 0.35 * (g_full - 1.0)))
    s = min(1.25, max(0.96, 1.06 * (1.0 + 0.45 * (0.30 / max(sat, 0.06) - 1.0))))
    return f"eq=contrast={c:.3f}:brightness={max(-0.12, min(0.06, br)):.3f}:gamma={g:.3f}:saturation={s:.3f}"


def _sample(a: Asset, start: float, dur: float) -> np.ndarray | None:
    sw, sh = 64, 114
    vf = f"scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh}"
    cmd = [ffmpeg(), "-v", "error", "-threads", "2"]
    if a.kind == "video":
        cmd += ["-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", a.path, "-vf", f"fps=1.5,{vf}"]
    else:
        cmd += ["-i", a.path, "-vf", vf]
    cmd += ["-frames:v", "4", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    try:
        raw = subprocess.run(cmd, capture_output=True, timeout=90).stdout
    except subprocess.TimeoutExpired:
        return None
    n = len(raw) // (sw * sh * 3)
    return np.frombuffer(raw[: n * sw * sh * 3], dtype=np.uint8).reshape(n, sh, sw, 3) if n else None


_MOVES = [  # (z0, z1, px0, px1, py0, py1): slow push-ins, pull-outs and drifts
    (1.00, 1.07, 0.50, 0.50, 0.50, 0.50),
    (1.05, 1.05, 0.25, 0.75, 0.50, 0.50),
    (1.07, 1.00, 0.50, 0.50, 0.50, 0.50),
    (1.00, 1.06, 0.50, 0.50, 0.55, 0.40),
    (1.05, 1.05, 0.75, 0.25, 0.50, 0.50),
    (1.00, 1.07, 0.40, 0.60, 0.50, 0.50),
]
_PHOTO_MOVES = [
    (1.00, 1.13, 0.50, 0.50, 0.50, 0.42),
    (1.06, 1.06, 0.12, 0.88, 0.50, 0.50),
    (1.13, 1.00, 0.50, 0.50, 0.45, 0.50),
    (1.06, 1.06, 0.88, 0.12, 0.50, 0.50),
]


def _focus_x(a: Asset, start: float, dur: float) -> float:
    """Horizontal centre of the animal (0..1) for this shot; 0.5 when unknown."""
    try:
        import detect
        hit = detect.subject_box(a.path, start, dur, a.width, a.height, is_photo=a.kind == "photo")
    except Exception as e:      # the detector is a nicety, never a reason to fail a render
        log(f"edit: subject detection skipped ({type(e).__name__})")
        return 0.5
    if not hit:
        return 0.5
    x0, _, x1, _ = hit[0]
    return min(0.9, max(0.1, (x0 + x1) / 2))


def _prep_photo(a: Asset, out: str, fx: float = 0.5) -> tuple[int, int]:
    """Cover-fit a photo to the 9:16 working size (keeping extra width for a pan). Returns its size."""
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = 120_000_000
    with Image.open(a.path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        iw, ih = im.size
        core_w, core_h = min(iw, ih * 9 / 16), min(ih, iw * 16 / 9)
        cw = min(iw, core_w * 1.45)
        left = int(min(max(0.0, fx * iw - cw / 2), iw - cw))
        box = (left, int((ih - core_h) * 0.42), int(left + cw), int((ih - core_h) * 0.42 + core_h))
        s = TH / core_h
        im = im.crop(box).resize((max(TW, int(round((box[2] - box[0]) * s))), TH), Image.LANCZOS)
        im.save(out, quality=95)
        return im.size


def render_shot(sh: Shot, out: str, work: str) -> None:
    a, n = sh.asset, sh.frames
    d = n / FPS
    grade = _grade(_sample(a, sh.src_start, d))
    if a.kind == "video":
        iw, ih = a.width, a.height
        core_w, core_h = min(iw, ih * 9 / 16), min(ih, iw * 16 / 9)
        cw = int(min(iw, core_w * 1.12)) // 2 * 2
        ch = int(core_h) // 2 * 2
        s = max(TW / core_w, TH / core_h)
        sw, shh = cw * s, ch * s
        z0, z1, px0, px1, py0, py1 = _MOVES[sh.move % len(_MOVES)]
        x0 = int(min(max(0.0, _focus_x(a, sh.src_start, d) * iw - cw / 2), iw - cw))
        pre = f"fps={FPS},crop={cw}:{ch}:{x0}:{(ih - ch) // 2},"
        inp = ["-ss", f"{sh.src_start:.3f}", "-t", f"{d + 0.5:.3f}", "-i", a.path]
        sharpen = ",unsharp=5:5:0.55:3:3:0.0" if min(iw, ih) < 1000 else ",unsharp=3:3:0.3:3:3:0.0"
    else:
        img = os.path.join(work, f"photo_{os.path.basename(out)}.jpg")
        sw, shh = _prep_photo(a, img, _focus_x(a, 0.0, 0.0))
        z0, z1, px0, px1, py0, py1 = _PHOTO_MOVES[sh.move % len(_PHOTO_MOVES)]
        pre = ""
        inp = ["-loop", "1", "-framerate", str(FPS), "-t", f"{d + 0.5:.3f}", "-i", img]
        sharpen = ""
    p = f"min(1\\,max(0\\,t/{d:.4f}))"
    z = f"({z0}+({z1 - z0:.4f})*{p})"
    vf = (f"{pre}scale=w='max({TW}\\,round({sw:.2f}*{z}))':h='max({TH}\\,round({shh:.2f}*{z}))':eval=frame:flags=bicubic,"
          f"setsar=1,crop={TW}:{TH}:x='(iw-{TW})*({px0}+({px1 - px0:.4f})*{p})':y='(ih-{TH})*({py0}+({py1 - py0:.4f})*{p})',"
          f"scale={W}:{H}:flags=bicubic,{grade}{sharpen},tpad=stop_mode=clone:stop=-1,format=yuv420p")
    run([ffmpeg(), "-v", "error", "-y", "-threads", str(threads()), *inp, "-an", "-sn", "-vf", vf, "-frames:v", str(n),
         "-r", str(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "13", "-g", str(FPS), "-pix_fmt", "yuv420p",
         "-video_track_timescale", "15360", "-threads", str(threads()), out], timeout=420)
    got = probe(out)
    if abs(got.get("duration", 0) - d) > 1.5 / FPS:
        raise RuntimeError(f"shot render produced {got.get('duration', 0):.2f}s instead of {d:.2f}s ({a.title[:40]})")


# ---------------------------------------------------------------- audio + final assembly
def _voice_chain(wav: str) -> str:
    """Two-pass loudnorm to -14 LUFS after a gentle high-pass and compressor."""
    pre = "highpass=f=70,acompressor=threshold=-21dB:ratio=2.5:attack=6:release=110:makeup=2"
    target = "I=-14:TP=-1.5:LRA=11"
    try:
        p = subprocess.run([ffmpeg(), "-hide_banner", "-nostats", "-i", wav, "-af",
                            f"{pre},loudnorm={target}:print_format=json", "-f", "null", "-"],
                           capture_output=True, text=True, timeout=180, errors="replace")
        m = json.loads(p.stderr[p.stderr.rindex("{"): p.stderr.rindex("}") + 1])
        vals = {k: float(m[k]) for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")}
        if all(math.isfinite(v) for v in vals.values()):
            return (f"{pre},loudnorm={target}:measured_I={vals['input_i']}:measured_TP={vals['input_tp']}:"
                    f"measured_LRA={vals['input_lra']}:measured_thresh={vals['input_thresh']}:"
                    f"offset={vals['target_offset']}:linear=true")
    except (ValueError, KeyError, subprocess.TimeoutExpired):
        pass
    return f"{pre},loudnorm={target}"


def assemble(segments: list[str], voice_wav: str, ass_path: str, total: float, out_mp4: str, work: str, seed: int = 0) -> None:
    total_f = int(round(total * FPS))
    with open(os.path.join(work, "concat.txt"), "w") as f:
        f.writelines(f"file '{os.path.abspath(s)}'\n" for s in segments)
    shutil.copy(ass_path, os.path.join(work, "subs.ass"))
    os.makedirs(os.path.join(work, "fonts"), exist_ok=True)
    for ttf in glob.glob(os.path.join(FONT_DIR, "*.ttf")):
        shutil.copy(ttf, os.path.join(work, "fonts"))
    fade = f"afade=t=out:st={max(0.0, total - 0.3):.3f}:d=0.3"
    fc = [f"[0:v]ass=subs.ass:fontsdir=fonts,format=yuv420p[v]",
          f"[1:a]{_voice_chain(voice_wav)},aresample=48000,apad=whole_dur={total:.3f}[voice]"]
    inputs = ["-f", "concat", "-safe", "0", "-i", "concat.txt", "-i", os.path.abspath(voice_wav)]
    tracks = sorted(glob.glob(os.path.join(MUSIC_DIR, "*.mp3")))
    if tracks:       # optional music bed, ~22 dB under the voice
        inputs += ["-stream_loop", "-1", "-i", tracks[seed % len(tracks)]]
        fc += [f"[2:a]aresample=48000,atrim=0:{total:.3f},loudnorm=I=-14:TP=-2:LRA=11,volume=-22dB,"
               f"afade=t=in:st=0:d=0.4[music]",
               f"[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,{fade}[a]"]
        log(f"edit: mixing music bed {os.path.basename(tracks[seed % len(tracks)])}")
    else:
        fc.append(f"[voice]{fade}[a]")
    run([ffmpeg(), "-v", "error", "-y", *inputs, "-filter_complex", ";".join(fc), "-map", "[v]", "-map", "[a]",
         "-frames:v", str(total_f), "-t", f"{total:.3f}", "-r", str(FPS),
         "-c:v", "libx264", "-preset", "fast", "-crf", "21", "-maxrate", "5500k", "-bufsize", "11000k",
         "-profile:v", "high", "-level", "4.2", "-pix_fmt", "yuv420p", "-g", str(FPS * 2), "-threads", str(threads()),
         "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart",
         os.path.abspath(out_mp4)], cwd=work, timeout=900)


def thumbnail(first_segment: str, out_jpg: str, work: str) -> None:
    """Sharpest well-exposed frame of the opening shot, 1080x1920 JPG."""
    from PIL import Image
    pat = os.path.join(work, "thumb_%02d.png")
    run([ffmpeg(), "-v", "error", "-y", "-i", first_segment, "-vf", "fps=4", "-frames:v", "12", pat], timeout=120)
    best, best_score = None, -1.0
    for fp in sorted(glob.glob(os.path.join(work, "thumb_*.png"))):
        with Image.open(fp) as im:
            g = np.asarray(im.convert("L").resize((270, 480)), dtype=np.float32)
        lap = g[1:-1, 1:-1] * 4 - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:]
        exposure = 1.0 - min(1.0, abs(float(g.mean()) - 120.0) / 120.0)
        score = float(lap.var()) * (0.4 + 0.6 * exposure)
        if score > best_score:
            best, best_score = fp, score
    if not best:
        raise RuntimeError("could not extract a thumbnail frame")
    with Image.open(best) as im:
        im.convert("RGB").resize((W, H)).save(out_jpg, quality=90, optimize=True)
