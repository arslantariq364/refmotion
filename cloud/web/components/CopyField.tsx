"use client";

import { useRef, useState } from "react";
import { IconCheck, IconCopy } from "./icons";

export function CopyField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <div className="copy-field">
      <div className="copy-head">
        <h3>{label}</h3>
        <button type="button" className="btn btn-small" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>
          {state === "copied" ? <IconCheck /> : <IconCopy />}
          <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : "Copy"}</span>
        </button>
      </div>
      <p className={mono ? "copy-value tags" : "copy-value"}>{value}</p>
    </div>
  );
}
