#!/usr/bin/env python3
"""WildCut cloud render worker.

    python cloud/worker/render.py --job-id <uuid>                       # DB + Vercel Blob (GitHub Actions)
    python cloud/worker/render.py --job-file job.json --local-out out/   # fully offline from DB/Blob

Env: DATABASE_URL, BLOB_READ_WRITE_TOKEN, optional PEXELS_API_KEY, PIXABAY_API_KEY.
Optional: FFMPEG_PATH, FFPROBE_PATH, WILDCUT_MODEL_DIR, WILDCUT_THREADS, KOKORO_MODEL, WHISPER_MODEL.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time
import traceback
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from common import FPS, H, W, JobError, log, probe  # noqa: E402

STAGE_FOOTAGE, STAGE_VOICE, STAGE_EDIT, STAGE_UPLOAD = \
    "Finding real footage", "Recording voiceover", "Editing & captions", "Uploading"


def _clean(s) -> str:
    return re.sub(r"\s+", " ", str(s or "")).strip()


def _as_obj(v) -> dict:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            v = {}
    return v if isinstance(v, dict) else {}


def render(job: dict, work: str, out_dir: str, progress) -> dict:
    import captions
    import edit
    import footage
    import voice

    script, profile, facts = _as_obj(job.get("script")), _as_obj(job.get("profile")), _as_obj(job.get("facts"))
    rows = [s for s in (script.get("sentences") or []) if isinstance(s, dict) and _clean(s.get("text"))]
    sentences = [_clean(s["text"]) for s in rows]
    subject = _clean(facts.get("subject")) or _clean(job.get("idea"))
    queries = [_clean(s.get("visual_query")) or subject for s in rows]
    if _clean(script.get("cta")):
        sentences.append(_clean(script["cta"]))
        queries.append(subject)
    if not sentences:
        raise JobError("The job has no script to narrate.")
    if not subject:
        raise JobError("The job has no subject to look for footage of.")
    n_words = sum(len(s.split()) for s in sentences)
    est_dur = n_words / 2.75 + 0.25 * len(sentences) + edit.TAIL
    est_shots = max(len(sentences), int(round(est_dur / 2.7)) + 1)
    log(f"job: subject='{subject}', {len(sentences)} sentences, {n_words} words, ~{est_dur:.0f}s, ~{est_shots} shots")

    # 1. footage -------------------------------------------------------------
    progress(STAGE_FOOTAGE, 5)
    assets, subj = footage.gather(subject, queries, os.path.join(work, "footage"), est_shots, 2.6,
                                  lambda f: progress(STAGE_FOOTAGE, 5 + int(25 * f)), prepare=edit.build_slots)

    # 2. voiceover -----------------------------------------------------------
    progress(STAGE_VOICE, 30)
    wav = os.path.join(work, "narration.wav")
    spans, narration_end, engine = voice.synthesize(sentences, _clean(profile.get("voice")) or "female_warm", wav)
    total = round((narration_end + edit.TAIL) * FPS) / FPS
    progress(STAGE_VOICE, 42)

    # 3. word timings --------------------------------------------------------
    words = captions.align(sentences, spans, wav)
    progress(STAGE_VOICE, 50)

    # 4. edit ----------------------------------------------------------------
    shots = edit.plan_shots(spans, words, total, queries)
    edit.assign(shots, assets, subj.tokens)
    progress(STAGE_EDIT, 54)
    segs = []
    for i, sh in enumerate(shots):
        seg = os.path.join(work, f"seg_{i:02d}.mp4")
        log(f"edit: shot {i + 1:2d}/{len(shots)} {sh.start_f / FPS:5.2f}-{sh.end_f / FPS:5.2f}s ({sh.dur:.2f}s) "
            f"{sh.asset.kind} '{sh.asset.title[:48]}' @{sh.src_start:.1f}s")
        edit.render_shot(sh, seg, work)
        segs.append(seg)
        progress(STAGE_EDIT, 54 + int(24 * (i + 1) / len(shots)))
    hook_end = min(2.2, max(1.6, spans[0][1] + 0.15))
    ass = os.path.join(work, "captions.ass")
    cap_stats = captions.build_ass(words, _clean(profile.get("caption_style")) or "bold_pop",
                                   _clean(script.get("hook")), hook_end, total, ass)
    log(f"edit: captions {cap_stats}")
    os.makedirs(out_dir, exist_ok=True)
    job_id = str(job.get("id") or "local")
    mp4, jpg = os.path.join(out_dir, f"{job_id}.mp4"), os.path.join(out_dir, f"{job_id}.jpg")
    edit.assemble(segs, wav, ass, total, mp4, work, seed=sum(map(ord, job_id)))
    edit.thumbnail(segs[0], jpg, work)
    progress(STAGE_EDIT, 90)

    info = probe(mp4)
    if not (info.get("has_video") and info.get("has_audio") and info.get("width") == W and info.get("height") == H
            and abs(info.get("duration", 0) - total) < 0.5):
        raise RuntimeError(f"final video failed validation: {info} (expected {W}x{H}, {total:.2f}s)")
    used, seen = [], set()
    for sh in shots:
        if sh.asset.page_url not in seen:
            seen.add(sh.asset.page_url)
            used.append(sh.asset.credit())
    kinds = [sh.asset.kind for sh in shots]
    log(f"done: {info['duration']:.2f}s, {os.path.getsize(mp4) / 1e6:.1f} MB, {len(shots)} shots "
        f"({kinds.count('video')} video / {kinds.count('photo')} photo) from {len(used)} sources, voice={engine}")
    return {"mp4": mp4, "jpg": jpg, "duration": float(info["duration"]), "sources": used,
            "shots": [{"start": sh.start_f / FPS, "end": sh.end_f / FPS, "kind": sh.asset.kind, "title": sh.asset.title,
                       "src_start": round(sh.src_start, 2)} for sh in shots]}


def human_error(e: BaseException) -> str:
    if isinstance(e, JobError):
        return str(e)[:400]
    msg = _clean(str(e))
    msg = re.sub(r"postgres(ql)?://\S+", "postgres://***", msg)     # never leak credentials
    msg = re.sub(r"(key|token)=[^&\s]+", r"\1=***", msg, flags=re.I)
    return f"Render failed ({type(e).__name__}): {msg[:240]}" if msg else f"Render failed ({type(e).__name__})."


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--job-id")
    ap.add_argument("--job-file", help="read the job (same shape as a jobs row) from JSON instead of the DB")
    ap.add_argument("--local-out", help="write <id>.mp4/.jpg/.sources.json here instead of uploading")
    ap.add_argument("--work-dir", help="scratch directory (default: a temp dir, removed afterwards)")
    ap.add_argument("--mark-failed", metavar="MESSAGE", help="only mark the job failed if it is still unfinished")
    a = ap.parse_args()

    if a.job_id:
        try:
            a.job_id = str(uuid.UUID(a.job_id.strip()))
        except ValueError:
            print("error: --job-id must be a UUID", file=sys.stderr)
            return 2
    if a.mark_failed:
        import store
        if not a.job_id:
            return 2
        changed = store.mark_failed_if_unfinished(a.job_id, a.mark_failed)
        log(f"mark-failed: {'updated' if changed else 'job already finished or missing; nothing changed'}")
        return 0
    use_db = bool(a.job_id) and not a.job_file
    if not a.job_id and not a.job_file:
        ap.error("give --job-id or --job-file")
    if not use_db and not a.local_out:
        ap.error("--job-file needs --local-out")

    work = a.work_dir or tempfile.mkdtemp(prefix="wildcut_", dir=os.environ.get("RUNNER_TEMP") or None)
    os.makedirs(work, exist_ok=True)
    t0 = time.time()
    state = {"stage": "", "pct": -1, "at": 0.0}

    def progress(stage: str, pct: int) -> None:
        pct = max(0, min(99, int(pct)))
        if stage == state["stage"] and (pct <= state["pct"] or (time.time() - state["at"] < 4 and pct < 90)):
            return
        state.update(stage=stage, pct=pct, at=time.time())
        log(f"--- {stage} {pct}%")
        if use_db:
            try:
                store.update_job(a.job_id, stage=stage, progress=pct)
            except Exception as e:      # progress is best-effort; the render matters more
                log(f"progress update failed: {type(e).__name__}")

    try:
        if use_db:
            import store
            job = store.fetch_job(a.job_id)
            store.update_job(a.job_id, status="rendering", stage=STAGE_FOOTAGE, progress=2, error=None)
        else:
            with open(a.job_file, encoding="utf-8") as f:
                job = json.load(f)
            job.setdefault("id", a.job_id or "local")
        out_dir = a.local_out or os.path.join(work, "out")
        res = render(job, work, out_dir, progress)
        job_id = str(job["id"])
        if a.local_out:
            with open(os.path.join(out_dir, f"{job_id}.sources.json"), "w", encoding="utf-8") as f:
                json.dump({"duration_sec": res["duration"], "sources": res["sources"], "shots": res["shots"]}, f, indent=2)
        if use_db:
            progress(STAGE_UPLOAD, 91)
            if a.local_out and not os.environ.get("BLOB_READ_WRITE_TOKEN"):
                raise JobError("BLOB_READ_WRITE_TOKEN is not configured, so the finished video cannot be uploaded.")
            video_url = store.blob_put(f"videos/{job_id}.mp4", res["mp4"], "video/mp4")
            progress(STAGE_UPLOAD, 97)
            thumb_url = store.blob_put(f"thumbs/{job_id}.jpg", res["jpg"], "image/jpeg")
            store.update_job(job_id, status="done", stage="Done", progress=100, video_url=video_url, thumb_url=thumb_url,
                             duration_sec=round(res["duration"], 2), sources=res["sources"], error=None)
        log(f"finished in {time.time() - t0:.0f}s -> {res['mp4']}")
        return 0
    except BaseException as e:
        traceback.print_exc()
        msg = human_error(e) if not isinstance(e, KeyboardInterrupt) else "The render was cancelled."
        log(f"FAILED: {msg}")
        if use_db:
            try:
                import store
                store.update_job(a.job_id, status="failed", stage="Failed", error=msg)
            except Exception as e2:
                log(f"could not record the failure in the database: {type(e2).__name__}")
        return 1
    finally:
        if not a.work_dir:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
