"""Postgres job row access and Vercel Blob upload (see cloud/CONTRACT.md)."""
from __future__ import annotations

import os
import time
from urllib.parse import quote

from common import JobError, log


# ---------------------------------------------------------------- database
def _connect():
    import psycopg

    url = os.environ.get("DATABASE_URL")
    if not url:
        raise JobError("DATABASE_URL is not configured for the render worker.")
    last = None
    for attempt in range(3):  # Neon can take a moment to wake a suspended compute
        try:
            return psycopg.connect(url, autocommit=True, connect_timeout=20)
        except psycopg.OperationalError as e:
            last = e
            time.sleep(2 + 3 * attempt)
    raise RuntimeError(f"could not connect to the database: {str(last).splitlines()[0] if str(last) else last}")


def fetch_job(job_id: str) -> dict:
    with _connect() as c:
        row = c.execute(
            "select id::text, idea, profile, script, seo, facts, status from jobs where id = %s", (job_id,)
        ).fetchone()
    if not row:
        raise JobError(f"Job {job_id} does not exist in the database.")
    keys = ("id", "idea", "profile", "script", "seo", "facts", "status")
    return dict(zip(keys, row))


def update_job(job_id: str, **fields) -> None:
    from psycopg.types.json import Jsonb

    if not fields:
        return
    cols, vals = [], []
    for k, v in fields.items():
        cols.append(f"{k} = %s")
        vals.append(Jsonb(v) if isinstance(v, (list, dict)) else v)
    with _connect() as c:
        c.execute(f"update jobs set {', '.join(cols)}, updated_at = now() where id = %s", (*vals, job_id))


def mark_failed_if_unfinished(job_id: str, message: str) -> bool:
    """Used by the workflow's `if: failure()` step. Never overwrites a done/failed row."""
    with _connect() as c:
        cur = c.execute(
            "update jobs set status = 'failed', stage = 'Failed', error = %s, updated_at = now() "
            "where id = %s and status not in ('done', 'failed')", (message[:500], job_id))
        return cur.rowcount > 0


# ---------------------------------------------------------------- Vercel Blob
# Primary = what the current @vercel/blob SDK sends (PUT vercel.com/api/blob/?pathname=..., api
# version 13, explicit access header). Fallback = the older path-style endpoint named in the contract.
_BLOB_ENDPOINTS = (
    ("sdk", "https://vercel.com/api/blob/?pathname={q}", "13"),
    ("legacy", "https://blob.vercel-storage.com/{p}", "7"),
)


def blob_put(pathname: str, file_path: str, content_type: str) -> str:
    import requests

    token = os.environ.get("BLOB_READ_WRITE_TOKEN", "").strip()
    if not token:
        raise JobError("BLOB_READ_WRITE_TOKEN is not configured, so the finished video cannot be uploaded.")
    parts = token.split("_")
    store_id = parts[3] if len(parts) > 4 else ""
    size = os.path.getsize(file_path)
    errors: list[str] = []
    for name, tmpl, version in _BLOB_ENDPOINTS:
        url = tmpl.format(q=quote(pathname, safe=""), p=quote(pathname, safe="/"))
        headers = {
            "authorization": f"Bearer {token}",
            "x-api-version": version,
            "x-vercel-blob-access": "public",
            "x-content-type": content_type,
            "x-add-random-suffix": "0",
            "x-allow-overwrite": "1",
            "x-content-length": str(size),
        }
        if store_id:
            headers["x-vercel-blob-store-id"] = store_id
        fatal = False
        for attempt in range(3):
            try:
                with open(file_path, "rb") as f:
                    r = requests.put(url, data=f, headers=headers, timeout=(20, 300))
            except requests.RequestException as e:
                errors.append(f"{name}: network error {type(e).__name__}")
                time.sleep(3 * (attempt + 1))
                continue
            if r.ok:
                try:
                    out = r.json().get("url")
                except ValueError:
                    out = None
                if out:
                    log(f"blob: uploaded {pathname} ({size / 1e6:.1f} MB) via {name} endpoint")
                    return out
                errors.append(f"{name}: HTTP {r.status_code} but no url in response")
                break
            try:
                err = r.json().get("error") or {}
                detail = f"{err.get('code', 'unknown_error')}: {err.get('message', '')}".strip()
            except ValueError:
                detail = (r.text or "").strip()[:160]
            errors.append(f"{name}: HTTP {r.status_code} {detail}")
            if r.status_code in (401, 403):
                fatal = True  # bad/expired token or wrong store: another endpoint will not help
                break
            if r.status_code == 429 or r.status_code >= 500:
                time.sleep(float(r.headers.get("retry-after") or 4 * (attempt + 1)))
                continue
            break
        if fatal:
            break
    log("blob: upload failed -> " + " | ".join(errors))
    raise JobError(f"Uploading {pathname} to Vercel Blob failed ({errors[-1] if errors else 'no response'}). "
                   "Check BLOB_READ_WRITE_TOKEN and that the Blob store allows public access.")
