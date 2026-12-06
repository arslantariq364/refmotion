"""Shared helpers for the WildCut render worker: logging, ffmpeg discovery, subprocess."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time

W, H, FPS = 1080, 1920, 30
_T0 = time.time()


class JobError(Exception):
    """An error whose message is safe and useful to show to the creator."""


def log(msg: str) -> None:
    print(f"[{time.time() - _T0:6.1f}s] {msg}", flush=True)


def threads() -> int:
    try:
        return max(1, int(os.environ.get("WILDCUT_THREADS", "") or min(4, os.cpu_count() or 2)))
    except ValueError:
        return 2


def _tool(env: str, name: str) -> str:
    p = os.environ.get(env) or shutil.which(name)
    if not p or not (os.path.isfile(p) or shutil.which(p)):
        raise JobError(f"{name} was not found on the render machine (set {env} or add it to PATH).")
    return p


def ffmpeg() -> str:
    return _tool("FFMPEG_PATH", "ffmpeg")


def ffprobe() -> str:
    return _tool("FFPROBE_PATH", "ffprobe")


def run(cmd: list[str], cwd: str | None = None, timeout: int = 600) -> subprocess.CompletedProcess:
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, errors="replace")
    if p.returncode != 0:
        tail = "\n".join((p.stderr or "").strip().splitlines()[-25:])
        print(f"COMMAND FAILED ({p.returncode}): {' '.join(cmd)}\n{tail}", file=sys.stderr, flush=True)
        raise RuntimeError(f"{os.path.basename(cmd[0])} failed: {tail.splitlines()[-1] if tail else p.returncode}")
    return p


def probe(path: str) -> dict:
    """Return {width,height,duration,has_video,has_audio,fps} for a media file ({} if unreadable)."""
    try:
        p = subprocess.run(
            [ffprobe(), "-v", "error", "-print_format", "json", "-show_streams", "-show_format", path],
            capture_output=True, text=True, timeout=60)
        d = json.loads(p.stdout or "{}")
    except (subprocess.TimeoutExpired, json.JSONDecodeError):
        return {}
    out: dict = {"has_video": False, "has_audio": False}
    for s in d.get("streams", []):
        if s.get("codec_type") == "video" and not out["has_video"] and s.get("disposition", {}).get("attached_pic") != 1:
            w, h = int(s.get("width") or 0), int(s.get("height") or 0)
            rot = 0
            for sd in s.get("side_data_list", []) or []:
                if "rotation" in sd:
                    rot = int(sd["rotation"])
            if abs(rot) in (90, 270):
                w, h = h, w
            num, _, den = (s.get("avg_frame_rate") or "0/1").partition("/")
            out.update(has_video=w > 0 and h > 0, width=w, height=h, codec=s.get("codec_name"),
                       fps=(float(num) / float(den or 1)) if float(den or 1) else 0.0,
                       vdur=float(s.get("duration") or 0))
        elif s.get("codec_type") == "audio":
            out["has_audio"] = True
            out["adur"] = float(s.get("duration") or 0)
    out["duration"] = float(d.get("format", {}).get("duration") or out.get("vdur") or 0)
    return out
