"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createJob } from "@/lib/client";
import type { Job } from "@/lib/types";
import { CopyField } from "./CopyField";
import { IconAlert, IconArrowLeft, IconCheck, IconDownload, IconRetry } from "./icons";

const POLL_MS = 4000;

// Stage names and progress bands come from cloud/CONTRACT.md.
const STAGES = [
  { label: "Finding real footage", until: 30 },
  { label: "Recording voiceover", until: 50 },
  { label: "Editing & captions", until: 90 },
  { label: "Uploading", until: 100 },
];

export function JobView({ id, initial, initialMissing }: { id: string; initial: Job | null; initialMissing: boolean }) {
  const [job, setJob] = useState<Job | null>(initial);
  const [missing, setMissing] = useState(initialMissing);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/jobs/${id}`, { cache: "no-store" });
      if (res.status === 404) return setMissing(true);
      if (!res.ok) throw new Error();
      setJob(await res.json());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, [id]);

  useEffect(() => {
    if (!initial && !initialMissing) load();
  }, [load, initial, initialMissing]);

  const active = !missing && (!job || job.status === "queued" || job.status === "rendering");
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, POLL_MS);
    const onShow = () => !document.hidden && load();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [active, load]);

  useEffect(() => {
    if (job) document.title = `${job.seo?.title || job.idea} · WildCut`;
  }, [job]);

  const back = (
    <Link href="/" className="back-link">
      <IconArrowLeft /> All videos
    </Link>
  );

  if (missing) {
    return (
      <div className="page narrow stack-m">
        {back}
        <h1>We couldn't find that video</h1>
        <p className="lede">The link may be mistyped, or the video may have been removed.</p>
        <div className="actions">
          <Link href="/" className="btn btn-primary">
            Make a new video
          </Link>
        </div>
      </div>
    );
  }

  if (!job) {
    return (
      <div className="page narrow stack-m">
        {back}
        {offline ? (
          <div className="notice notice-error" role="alert">
            <IconAlert />
            <span>
              We couldn't load this video. Check your connection.{" "}
              <button type="button" className="link-btn" onClick={load}>
                Try again
              </button>
            </span>
          </div>
        ) : (
          <div className="stack-m skeleton" aria-busy="true" aria-label="Loading your video">
            <span className="bone w60 tall" />
            <span className="bone w100 block" />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page stack-l">
      <div className="stack-s">
        {back}
        <h1 className="job-title">{job.seo?.title || job.idea}</h1>
      </div>

      {job.status === "done" && job.video_url ? (
        <Done job={job} />
      ) : job.status === "failed" || job.status === "done" ? (
        <Failed job={job} />
      ) : (
        <Rendering job={job} offline={offline} />
      )}
    </div>
  );
}

function Rendering({ job, offline }: { job: Job; offline: boolean }) {
  const progress = Math.min(Math.max(job.progress, 0), 100);
  const queued = job.status === "queued";
  const current = queued ? -1 : STAGES.findIndex((s) => progress < s.until);

  return (
    <>
      <section className="panel stack-m" aria-labelledby="progress-h">
        <div className="progress-head">
          <h2 id="progress-h" aria-live="polite">
            {queued ? "Getting the editor ready" : job.stage}
          </h2>
          <span className="progress-num">{progress}%</span>
        </div>
        <div
          className="bar bar-live"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          aria-labelledby="progress-h"
        >
          <span style={{ width: `${Math.max(progress, 3)}%` }} />
        </div>
        <ol className="stages">
          {STAGES.map((s, i) => {
            const state = current === -1 ? "todo" : i < current ? "done" : i === current ? "now" : "todo";
            return (
              <li key={s.label} className={`stage stage-${state}`} aria-current={state === "now" ? "step" : undefined}>
                <span className="stage-mark">{state === "done" ? <IconCheck width={14} height={14} /> : null}</span>
                {s.label}
              </li>
            );
          })}
        </ol>
        <p className="help">
          A video usually takes 3 to 6 minutes. You can leave this page. It will be waiting under "Your videos" when it's
          done.
        </p>
        {offline && (
          <p className="notice notice-warn" role="status">
            <IconAlert /> <span>Connection lost. We'll keep checking. Your video is still being made.</span>
          </p>
        )}
      </section>
      <ScriptBlock job={job} heading="While you wait, here's the script" />
    </>
  );
}

function Failed({ job }: { job: Job }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function retry() {
    setBusy(true);
    setError(null);
    try {
      const id = await createJob(job.idea);
      router.push(`/v/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  const reason =
    job.error === "Render timed out"
      ? "The render took too long and was stopped. This is usually temporary."
      : job.error || "Something went wrong while making this video.";

  return (
    <>
      <section className="panel panel-error stack-m" aria-labelledby="fail-h">
        <h2 id="fail-h">This video didn't finish</h2>
        <p role="alert">{reason}</p>
        <div className="actions">
          <button type="button" className="btn btn-primary" onClick={retry} disabled={busy} aria-busy={busy}>
            {busy ? <span className="spinner" aria-hidden /> : <IconRetry />} {busy ? "Starting again…" : "Try again"}
          </button>
          <Link href="/" className="btn btn-quiet">
            Start a different idea
          </Link>
        </div>
        {error && (
          <p className="notice notice-error" role="alert">
            <IconAlert /> <span>{error}</span>
          </p>
        )}
        <p className="help">Trying again makes a new video from the same idea: "{job.idea}".</p>
      </section>
      <ScriptBlock job={job} heading="The script we wrote" />
    </>
  );
}

function Done({ job }: { job: Job }) {
  const seo = job.seo;
  const video = useRef<HTMLVideoElement>(null);
  // Vercel Blob serves a file as an attachment when ?download=1 is present.
  const downloadUrl = job.video_url + (job.video_url!.includes("?") ? "&" : "?") + "download=1";
  const filename = `${(job.facts?.subject || job.idea).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "wildcut"}.mp4`;

  return (
    <div className="result">
      <div className="result-video stack-m">
        <div className="player">
          <video
            ref={video}
            src={job.video_url!}
            poster={job.thumb_url ?? undefined}
            controls
            playsInline
            preload="metadata"
            aria-label={`Video: ${seo?.title || job.idea}`}
          />
        </div>
        <a className="btn btn-primary btn-large" href={downloadUrl} download={filename}>
          <IconDownload /> Download video
        </a>
        <Link href="/" className="btn btn-quiet">
          Make another video
        </Link>
      </div>

      <div className="result-text stack-l">
        {seo && (
          <section className="stack-m" aria-labelledby="post-h">
            <div className="stack-xs">
              <h2 id="post-h">Post details</h2>
              <p className="help">Copy these in when you upload, so more people find your video.</p>
            </div>
            <CopyField label="Title" value={seo.title} />
            <CopyField label="Description" value={seo.description} />
            <CopyField label="Hashtags" value={seo.hashtags.join(" ")} mono />
            <CopyField label="Tags" value={seo.tags.join(", ")} mono />
          </section>
        )}
        <ScriptBlock job={job} heading="Script" />
        <Credits job={job} />
      </div>
    </div>
  );
}

function ScriptBlock({ job, heading }: { job: Job; heading: string }) {
  const script = job.script;
  if (!script?.sentences?.length) return null;
  return (
    <section className="stack-m" aria-labelledby="script-h">
      <h2 id="script-h">{heading}</h2>
      <div className="script">
        {script.hook && (
          <p className="script-hook">
            <span className="script-tag">On screen</span> {script.hook}
          </p>
        )}
        <p className="script-body">
          {script.sentences.map((s, i) => (
            <span key={i}>{s.text} </span>
          ))}
          {script.cta}
        </p>
        {job.facts?.source_url && (
          <p className="help">
            Facts from{" "}
            <a href={job.facts.source_url} target="_blank" rel="noreferrer">
              Wikipedia: {job.facts.subject}
            </a>
          </p>
        )}
      </div>
    </section>
  );
}

function Credits({ job }: { job: Job }) {
  const sources = Array.isArray(job.sources) ? job.sources.filter((s) => s && (s.title || s.url)) : [];
  if (!sources.length) return null;
  return (
    <section className="stack-m" aria-labelledby="credits-h">
      <div className="stack-xs">
        <h2 id="credits-h">Footage credits</h2>
        <p className="help">Real footage from these creators. Add them to your description where the licence asks for it.</p>
      </div>
      <ul className="credits">
        {sources.map((s, i) => (
          <li key={i}>
            {s.url ? (
              <a href={s.url} target="_blank" rel="noreferrer">
                {s.title || s.url}
              </a>
            ) : (
              <span>{s.title}</span>
            )}
            <span className="credit-meta">{[s.author, s.provider, s.license].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
      <CopyField
        label="Credits as text"
        value={sources
          .map((s) => [s.title, s.author && `by ${s.author}`, s.provider && `(${s.provider})`, s.license, s.url].filter(Boolean).join(" "))
          .join("\n")}
      />
    </section>
  );
}
