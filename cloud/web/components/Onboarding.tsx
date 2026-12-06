"use client";

import { useEffect, useRef, useState } from "react";
import type { Profile } from "@/lib/types";
import { DEFAULT_PROFILE } from "@/lib/profile";
import { IconArrowLeft, IconArrowRight } from "./icons";
import { CaptionField, ExtrasFields, LengthField, NicheField, PlatformField, ToneField, VoiceField } from "./ProfileFields";

const STEPS = [
  { title: "What kind of videos do you make?", lede: "Three quick questions so every video fits your channel. You can change these anytime." },
  { title: "Where will they be posted?", lede: "We'll size the script and the post text to match." },
  { title: "How should they sound and look?", lede: "The defaults work well. Change them if you like." },
];

export function Onboarding({ onDone }: { onDone: (p: Profile) => void }) {
  const [step, setStep] = useState(0);
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setProfile((p) => ({ ...p, [key]: value }));

  useEffect(() => {
    // move focus to the new question so keyboard and screen-reader users follow along
    if (first.current) first.current = false;
    else heading.current?.focus();
  }, [step]);

  const last = step === STEPS.length - 1;

  return (
    <form
      className="onboarding stack-l"
      onSubmit={(e) => {
        e.preventDefault();
        if (last) onDone(profile);
        else setStep(step + 1);
      }}
    >
      <div className="stack-s">
        <p className="step-count" aria-live="polite">
          Step {step + 1} of {STEPS.length}
        </p>
        <div className="step-track" aria-hidden>
          {STEPS.map((_, i) => (
            <span key={i} className={i <= step ? "on" : ""} />
          ))}
        </div>
        <h1 ref={heading} tabIndex={-1}>
          {STEPS[step].title}
        </h1>
        <p className="lede">{STEPS[step].lede}</p>
      </div>

      {step === 0 && (
        <div className="stack-l">
          <NicheField profile={profile} set={set} />
          <ToneField profile={profile} set={set} />
        </div>
      )}
      {step === 1 && (
        <div className="stack-l">
          <PlatformField profile={profile} set={set} />
          <LengthField profile={profile} set={set} />
        </div>
      )}
      {step === 2 && (
        <div className="stack-l">
          <VoiceField profile={profile} set={set} />
          <CaptionField profile={profile} set={set} />
          <ExtrasFields profile={profile} set={set} />
        </div>
      )}

      <div className="actions">
        {step > 0 && (
          <button type="button" className="btn btn-quiet" onClick={() => setStep(step - 1)}>
            <IconArrowLeft /> Back
          </button>
        )}
        <button type="submit" className="btn btn-primary grow">
          {last ? "Start creating" : "Continue"} <IconArrowRight />
        </button>
      </div>
      <button type="button" className="link-btn center" onClick={() => onDone(DEFAULT_PROFILE)}>
        Skip and use the defaults
      </button>
    </form>
  );
}
