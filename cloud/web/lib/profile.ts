import type { CaptionStyle, LengthSec, Platform, Profile, Tone, Voice } from "./types";

export const DEFAULT_PROFILE: Profile = {
  niche: "animals",
  audience: "general",
  tone: "fun",
  length_sec: 30,
  voice: "female_warm",
  caption_style: "bold_pop",
  platform: "shorts",
  language: "en",
  channel_name: "",
  notes: "",
};

export const NICHES: { value: string; label: string }[] = [
  { value: "animals", label: "All animals" },
  { value: "wild mammals", label: "Wild mammals" },
  { value: "ocean life", label: "Ocean life" },
  { value: "birds", label: "Birds" },
  { value: "reptiles and insects", label: "Reptiles & insects" },
  { value: "pets", label: "Pets" },
];

export const TONES: { value: Tone; label: string; hint: string }[] = [
  { value: "fun", label: "Fun", hint: "Playful and surprising" },
  { value: "dramatic", label: "Dramatic", hint: "High stakes, big reveals" },
  { value: "calm", label: "Calm", hint: "Gentle, documentary feel" },
  { value: "educational", label: "Educational", hint: "Clear and factual" },
];

export const LENGTHS: { value: LengthSec; label: string }[] = [
  { value: 20, label: "20s" },
  { value: 30, label: "30s" },
  { value: 45, label: "45s" },
  { value: 60, label: "60s" },
];

export const VOICES: { value: Voice; label: string }[] = [
  { value: "female_warm", label: "Warm female" },
  { value: "female_bright", label: "Bright female" },
  { value: "male_deep", label: "Deep male" },
  { value: "male_calm", label: "Calm male" },
  { value: "british_female", label: "British female" },
];

export const CAPTION_STYLES: { value: CaptionStyle; label: string; hint: string }[] = [
  { value: "bold_pop", label: "Bold pop", hint: "Big words that punch in" },
  { value: "clean", label: "Clean", hint: "Simple subtitles" },
  { value: "karaoke", label: "Karaoke", hint: "Words light up as spoken" },
];

export const PLATFORMS: { value: Platform; label: string }[] = [
  { value: "shorts", label: "YouTube Shorts" },
  { value: "reels", label: "Instagram Reels" },
  { value: "tiktok", label: "TikTok" },
];

function oneOf<T extends string | number>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function text(v: unknown, max: number, fallback = ""): string {
  if (typeof v !== "string") return fallback;
  return v.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Coerce anything (localStorage, request body) into a complete, safe profile. */
export function normalizeProfile(input: unknown): Profile {
  const p = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_PROFILE;
  return {
    niche: text(p.niche, 60) || d.niche,
    audience: text(p.audience, 60) || d.audience,
    tone: oneOf(p.tone, TONES.map((t) => t.value), d.tone),
    length_sec: oneOf(Number(p.length_sec) as LengthSec, LENGTHS.map((l) => l.value), d.length_sec),
    voice: oneOf(p.voice, VOICES.map((v) => v.value), d.voice),
    caption_style: oneOf(p.caption_style, CAPTION_STYLES.map((c) => c.value), d.caption_style),
    platform: oneOf(p.platform, PLATFORMS.map((x) => x.value), d.platform),
    language: "en",
    channel_name: text(p.channel_name, 60),
    notes: text(p.notes, 400),
  };
}
