"""Voiceover: Kokoro ONNX sentence by sentence (exact sentence timings), espeak-ng as a last resort."""
from __future__ import annotations

import os
import subprocess
import tempfile

import numpy as np
import requests
import soundfile as sf

from common import JobError, log, threads

VOICES = {"female_warm": "af_heart", "female_bright": "af_bella", "male_deep": "am_adam",
          "male_calm": "am_michael", "british_female": "bf_emma"}
_RELEASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
LEAD_IN = 0.06          # silence before the first word
GAP = 0.20              # natural breath between sentences
GAP_AFTER_HOOK = 0.30   # let the spoken hook land


def model_dir() -> str:
    d = os.environ.get("WILDCUT_MODEL_DIR") or os.path.join(os.path.expanduser("~"), ".cache", "wildcut")
    os.makedirs(d, exist_ok=True)
    return d


def _ensure(name: str) -> str:
    path = os.path.join(model_dir(), name)
    if os.path.exists(path) and os.path.getsize(path) > 1_000_000:
        return path
    log(f"voice: downloading {name}")
    tmp = path + ".part"
    with requests.get(_RELEASE + name, stream=True, timeout=(20, 120)) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    os.replace(tmp, path)
    return path


def _trim(x: np.ndarray, sr: int) -> np.ndarray:
    """Cut leading/trailing silence so the gaps between sentences are exactly the ones we choose."""
    if x.size == 0:
        return x
    win = max(1, int(sr * 0.01))
    n = x.size // win
    if n < 3:
        return x
    rms = np.sqrt((x[: n * win].reshape(n, win) ** 2).mean(axis=1))
    loud = np.where(rms > max(0.012, rms.max() * 0.04))[0]
    if loud.size == 0:
        return x
    a = max(0, loud[0] * win - int(sr * 0.015))
    b = min(x.size, (loud[-1] + 1) * win + int(sr * 0.06))
    y = x[a:b].copy()
    fade = min(int(sr * 0.008), y.size // 4)
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        y[:fade] *= ramp
        y[-fade:] *= ramp[::-1]
    return y


def _kokoro(sentences: list[str], voice: str, speed: float):
    import onnxruntime as ort
    from kokoro_onnx import Kokoro

    model = _ensure(os.environ.get("KOKORO_MODEL") or "kokoro-v1.0.onnx")
    voices = _ensure("voices-v1.0.bin")
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = threads()
    opts.inter_op_num_threads = 1
    try:
        k = Kokoro.from_session(ort.InferenceSession(model, sess_options=opts, providers=["CPUExecutionProvider"]), voices)
    except AttributeError:      # very old kokoro-onnx without from_session
        k = Kokoro(model, voices)
    lang = "en-gb" if voice.startswith(("bf_", "bm_")) else "en-us"
    clips, sr = [], 24000
    for s in sentences:
        samples, sr = k.create(s, voice=voice, speed=speed, lang=lang)
        clips.append(np.asarray(samples, dtype=np.float32).reshape(-1))
    del k
    return clips, sr


def _espeak(sentences: list[str], voice: str, speed: float):
    clips, sr = [], 22050
    v = "en-gb" if voice.startswith(("bf_", "bm_")) else "en-us"
    for s in sentences:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as t:
            tmp = t.name
        try:
            subprocess.run(["espeak-ng", "-v", v, "-s", str(int(165 * speed)), "-w", tmp, s],
                           check=True, capture_output=True, timeout=60)
            x, sr = sf.read(tmp, dtype="float32")
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        clips.append(x.reshape(-1) if x.ndim == 1 else x.mean(axis=1))
    return clips, sr


def synthesize(sentences: list[str], voice_id: str, out_wav: str, speed: float = 1.07):
    """Write the full narration to out_wav. Returns ([(start, end)] per sentence, narration_end, engine)."""
    voice = VOICES.get(voice_id or "", "af_heart")
    engine = "kokoro"
    try:
        clips, sr = _kokoro(sentences, voice, speed)
    except Exception as e:
        log(f"voice: Kokoro failed ({type(e).__name__}: {str(e)[:160]}); falling back to espeak-ng")
        engine = "espeak-ng"
        try:
            clips, sr = _espeak(sentences, voice, speed)
        except Exception as e2:
            raise JobError(f"The voiceover could not be generated (Kokoro and espeak-ng both failed: {type(e2).__name__}).")
    parts, spans, t = [np.zeros(int(sr * LEAD_IN), dtype=np.float32)], [], LEAD_IN
    for i, c in enumerate(clips):
        c = _trim(c, sr)
        if c.size < sr * 0.1:
            raise JobError(f"The voiceover came out empty for sentence {i + 1}.")
        spans.append((t, t + c.size / sr))
        parts.append(c)
        t += c.size / sr
        if i < len(clips) - 1:
            gap = GAP_AFTER_HOOK if i == 0 else GAP
            parts.append(np.zeros(int(sr * gap), dtype=np.float32))
            t += int(sr * gap) / sr
    audio = np.concatenate(parts)
    peak = float(np.abs(audio).max()) or 1.0
    sf.write(out_wav, (audio / peak * 0.89).astype(np.float32), sr, subtype="PCM_16")
    log(f"voice: {engine} voice={voice} speed={speed} -> {t:.2f}s over {len(clips)} sentences")
    return spans, t, engine
