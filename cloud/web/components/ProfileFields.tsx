"use client";

import { useId } from "react";
import type { Profile } from "@/lib/types";
import { CAPTION_STYLES, LENGTHS, NICHES, PLATFORMS, TONES, VOICES } from "@/lib/profile";

type Option<T> = { value: T; label: string; hint?: string };

export function Choice<T extends string | number>({
  legend,
  options,
  value,
  onChange,
  columns,
}: {
  legend: string;
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  columns?: 2 | 4;
}) {
  const name = useId();
  return (
    <fieldset className="choice">
      <legend>{legend}</legend>
      <div className={`choice-grid${columns ? ` cols-${columns}` : ""}`}>
        {options.map((o) => (
          <label key={String(o.value)} className="option">
            <input
              type="radio"
              name={name}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
            />
            <span className="option-label">{o.label}</span>
            {o.hint ? <span className="option-hint">{o.hint}</span> : null}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

type Setter = <K extends keyof Profile>(key: K, value: Profile[K]) => void;
type FieldProps = { profile: Profile; set: Setter };

export const NicheField = ({ profile, set }: FieldProps) => (
  <Choice legend="What are your videos about?" options={NICHES} value={profile.niche} onChange={(v) => set("niche", v)} columns={2} />
);
export const ToneField = ({ profile, set }: FieldProps) => (
  <Choice legend="How should they feel?" options={TONES} value={profile.tone} onChange={(v) => set("tone", v)} columns={2} />
);
export const PlatformField = ({ profile, set }: FieldProps) => (
  <Choice legend="Where do you post most?" options={PLATFORMS} value={profile.platform} onChange={(v) => set("platform", v)} />
);
export const LengthField = ({ profile, set }: FieldProps) => (
  <Choice legend="How long should each video be?" options={LENGTHS} value={profile.length_sec} onChange={(v) => set("length_sec", v)} columns={4} />
);
export const VoiceField = ({ profile, set }: FieldProps) => (
  <Choice legend="Pick a narrator" options={VOICES} value={profile.voice} onChange={(v) => set("voice", v)} columns={2} />
);
export const CaptionField = ({ profile, set }: FieldProps) => (
  <Choice legend="Caption style" options={CAPTION_STYLES} value={profile.caption_style} onChange={(v) => set("caption_style", v)} />
);

export function ExtrasFields({ profile, set }: FieldProps) {
  const id = useId();
  return (
    <div className="stack-m">
      <div className="field">
        <label htmlFor={`${id}-ch`}>
          Channel name <span className="optional">optional</span>
        </label>
        <input
          id={`${id}-ch`}
          className="input"
          type="text"
          maxLength={60}
          autoComplete="off"
          placeholder="e.g. Wild Minute"
          value={profile.channel_name}
          onChange={(e) => set("channel_name", e.target.value)}
        />
        <p className="help">Used in the sign-off, like "Follow Wild Minute for more".</p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-notes`}>
          Anything else we should know? <span className="optional">optional</span>
        </label>
        <textarea
          id={`${id}-notes`}
          className="input"
          rows={3}
          maxLength={400}
          placeholder="e.g. My viewers are mostly kids. Keep it gentle, no hunting scenes."
          value={profile.notes}
          onChange={(e) => set("notes", e.target.value)}
        />
      </div>
    </div>
  );
}
