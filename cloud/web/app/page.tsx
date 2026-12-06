"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Onboarding } from "@/components/Onboarding";
import { IconAlert, IconArrowRight, IconChevron } from "@/components/icons";
import { createJob, getClientId, loadProfile, saveProfile, timeAgo } from "@/lib/client";
import type { JobListItem } from "@/lib/types";

const EXAMPLES = ["Snow leopards", "Red panda", "How octopuses escape", "Axolotl", "Honey badger"];
const WORKING = ["Researching the facts", "Writing your script", "Sending it to the editor"];

export default function Home() {
  const [ready, setReady] = useState(false);
  const [onboarded, setOnboarded] = useState(false);

  useEffect(() => {
    setOnboarded(loadProfile() !== null);
    setReady(true);
  }, []);

  if (!ready) return <div className="page" aria-busy="true" />;
  if (!onboarded) {
    return (
      <div className="page narrow">
        <Onboarding
          onDone={(p) => {
            saveProfile(p);
            setOnboarded(true);
            window.scrollTo(0, 0);
          }}
        />
      </div>
    );
  }
  return <Create />;
}

function Create() {
  const router = useRouter();
  const [idea, setIdea] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!busy) return;
    setPhase(0);
    const t = setInterval(() => setPhase((p) => Math.min(p + 1, WORKING.length - 1)), 3500);
    return () => clearInterval(t);
  }, [busy]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const text = idea.trim();
    if (text.length < 2) {
      setError("Type what your video is about first, like \"snow leopards\".");
      input.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const id = await createJob(text);
      router.push(`/v/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="page stack-xl">
      <form className="create stack-m" onSubmit={submit} noValidate>
        <h1>
          <label htmlFor="idea">What's your video about?</label>
        </h1>
        <input
          id="idea"
          ref={input}
          className="input input-hero"
          type="text"
          inputMode="text"
          enterKeyHint="go"
          autoComplete="off"
          maxLength={200}
          placeholder="An animal or a question about one"
          value={idea}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "idea-error" : "idea-help"}
          onChange={(e) => {
            setIdea(e.target.value);
            if (error) setError(null);
          }}
        />
        {error && (
          <p id="idea-error" className="notice notice-error" role="alert">
            <IconAlert /> <span>{error}</span>
          </p>
        )}
        <div className="chips" role="group" aria-label="Example ideas">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              className="chip"
              disabled={busy}
              onClick={() => {
                setIdea(ex);
                setError(null);
                input.current?.focus();
              }}
            >
              {ex}
            </button>
          ))}
        </div>
        <button type="submit" className="btn btn-primary btn-large" disabled={busy} aria-busy={busy}>
          {busy ? (
            <>
              <span className="spinner" aria-hidden /> <span aria-live="polite">{WORKING[phase]}…</span>
            </>
          ) : (
            <>
              Generate video <IconArrowRight />
            </>
          )}
        </button>
        <p id="idea-help" className="help center">
          We research real facts, write the script, and edit it with real footage, a voiceover and captions. It takes
          about 3 to 6 minutes.
        </p>
      </form>

      <VideoList />
    </div>
  );
}

function VideoList() {
  const [jobs, setJobs] = useState<JobListItem[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/jobs?client_id=${getClientId()}`, { cache: "no-store" });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setJobs(data.jobs);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const active = jobs?.some((j) => j.status === "queued" || j.status === "rendering") ?? false;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      if (!document.hidden) load();
    }, 5000);
    return () => clearInterval(t);
  }, [active, load]);

  return (
    <section className="stack-m" aria-labelledby="videos-h">
      <h2 id="videos-h">Your videos</h2>

      {jobs === null && !failed && (
        <ul className="video-list" aria-hidden>
          {[0, 1].map((i) => (
            <li key={i} className="video-row skeleton">
              <span className="thumb" />
              <span className="video-text">
                <span className="bone w60" />
                <span className="bone w30" />
              </span>
            </li>
          ))}
        </ul>
      )}

      {failed && jobs === null && (
        <div className="notice notice-error" role="alert">
          <IconAlert />
          <span>
            We couldn't load your videos.{" "}
            <button type="button" className="link-btn" onClick={load}>
              Try again
            </button>
          </span>
        </div>
      )}

      {jobs?.length === 0 && (
        <p className="empty">
          Nothing here yet. Type an idea above, or tap one of the examples, and your first video will appear here while
          it's being made.
        </p>
      )}

      {jobs && jobs.length > 0 && (
        <ul className="video-list">
          {jobs.map((j) => (
            <li key={j.id}>
              <Link href={`/v/${j.id}`} className="video-row">
                <span className="thumb">
                  {j.thumb_url ? <img src={j.thumb_url} alt="" loading="lazy" /> : null}
                </span>
                <span className="video-text">
                  <span className="video-title">{j.title || j.idea}</span>
                  <Status job={j} />
                </span>
                <IconChevron className="row-chevron" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Status({ job }: { job: JobListItem }) {
  if (job.status === "done") {
    return (
      <span className="video-meta">
        <span className="dot dot-done" /> Ready · {timeAgo(job.created_at)}
      </span>
    );
  }
  if (job.status === "failed") {
    return (
      <span className="video-meta">
        <span className="dot dot-failed" /> Didn't finish · {timeAgo(job.created_at)}
      </span>
    );
  }
  return (
    <span className="video-meta stack-xs">
      <span>
        <span className="dot dot-live" /> {job.status === "queued" ? "Starting up" : job.stage} · {job.progress}%
      </span>
      <span className="bar bar-thin" aria-hidden>
        <span style={{ width: `${Math.max(job.progress, 4)}%` }} />
      </span>
    </span>
  );
}
