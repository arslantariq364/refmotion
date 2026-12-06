"""Where is the animal? A small COCO detector (YOLOX-tiny, Apache-2.0, ONNX) is used only to
choose the 9:16 crop position for each shot. If it is unavailable or sees nothing, the crop
stays centred."""
from __future__ import annotations

import os
import subprocess

import numpy as np

from common import ffmpeg, log, threads

_URL = "https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx"
_SIZE = 416
_ANIMALS = set(range(14, 24)) | {77}     # COCO: bird cat dog horse sheep cow elephant bear zebra giraffe (+ teddy bear)
_session = None
_failed = False


def _load():
    global _session, _failed
    if _session is not None or _failed:
        return _session
    try:
        import onnxruntime as ort
        import requests
        from voice import model_dir
        path = os.path.join(model_dir(), "yolox_tiny.onnx")
        if not os.path.exists(path) or os.path.getsize(path) < 1_000_000:
            log("detect: downloading yolox_tiny.onnx")
            r = requests.get(_URL, timeout=(20, 120))
            r.raise_for_status()
            with open(path + ".part", "wb") as f:
                f.write(r.content)
            os.replace(path + ".part", path)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads()
        _session = ort.InferenceSession(path, sess_options=opts, providers=["CPUExecutionProvider"])
    except Exception as e:
        _failed = True
        log(f"detect: subject detector unavailable ({type(e).__name__}); using centred crops")
    return _session


def available() -> bool:
    """True when the detector model loaded (so 'nothing detected' is meaningful)."""
    return _load() is not None


def _grids() -> tuple[np.ndarray, np.ndarray]:
    g, s = [], []
    for stride in (8, 16, 32):
        n = _SIZE // stride
        ys, xs = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        g.append(np.stack([xs, ys], -1).reshape(-1, 2))
        s.append(np.full((n * n, 1), stride))
    return np.concatenate(g).astype(np.float32), np.concatenate(s).astype(np.float32)


def frames(path: str, start: float, dur: float, n: int, is_photo: bool):
    """n frames letterboxed to 416x416 BGR. Returns (array[n,416,416,3], scale_w, pad_x) helpers via shape."""
    vf = f"scale={_SIZE}:{_SIZE}:force_original_aspect_ratio=decrease,pad={_SIZE}:{_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x727272"
    cmd = [ffmpeg(), "-v", "error", "-threads", "2"]
    if is_photo:
        cmd += ["-i", path, "-vf", vf, "-frames:v", "1"]
    else:
        cmd += ["-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", path, "-vf", f"fps={max(0.5, n / max(dur, 0.5)):.3f},{vf}",
                "-frames:v", str(n)]
    cmd += ["-f", "rawvideo", "-pix_fmt", "bgr24", "-"]
    try:
        raw = subprocess.run(cmd, capture_output=True, timeout=90).stdout
    except subprocess.TimeoutExpired:
        return None
    k = len(raw) // (_SIZE * _SIZE * 3)
    return np.frombuffer(raw[: k * _SIZE * _SIZE * 3], dtype=np.uint8).reshape(k, _SIZE, _SIZE, 3) if k else None


def subject_box(path: str, start: float, dur: float, width: int, height: int, is_photo: bool = False, n: int = 3):
    """(x0, y0, x1, y1) of the animal as fractions of the frame, spanning its positions across the
    shot, then mean confidence, share of frames with a detection and the median box width.
    None when nothing animal-like was found."""
    sess = _load()
    if sess is None:
        return None
    fr = frames(path, start, dur, n, is_photo)
    if fr is None:
        return None
    grid, stride = _grids()
    scale = min(_SIZE / width, _SIZE / height)
    pad_x, pad_y = (_SIZE - width * scale) / 2, (_SIZE - height * scale) / 2
    boxes = []
    for f in fr:
        x = f.astype(np.float32).transpose(2, 0, 1)[None]
        out = sess.run(None, {sess.get_inputs()[0].name: x})[0][0]
        cls = out[:, 5:]
        idx = cls.argmax(1)
        score = out[:, 4] * cls[np.arange(len(out)), idx]
        ok = np.array([i in _ANIMALS for i in idx]) & (score > 0.30)
        if not ok.any():
            continue
        cand = np.where(ok)[0]
        cxy = (out[cand, :2] + grid[cand]) * stride[cand]
        wh = np.exp(np.minimum(out[cand, 2:4], 8)) * stride[cand]
        area = wh[:, 0] * wh[:, 1]
        b = int(np.argmax(score[cand] * np.sqrt(area)))       # favour the big, confident animal
        cx, cy, w, h = (cxy[b, 0] - pad_x) / scale, (cxy[b, 1] - pad_y) / scale, wh[b, 0] / scale, wh[b, 1] / scale
        boxes.append(((cx - w / 2) / width, (cy - h / 2) / height, (cx + w / 2) / width, (cy + h / 2) / height,
                      float(score[cand][b])))
    if not boxes:
        return None
    a = np.array(boxes)
    box = (float(max(0.0, a[:, 0].min())), float(max(0.0, a[:, 1].min())),
           float(min(1.0, a[:, 2].max())), float(min(1.0, a[:, 3].max())))
    return box, float(a[:, 4].mean()), len(boxes) / len(fr), float(np.median(a[:, 2] - a[:, 0]))
