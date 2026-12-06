// Shapes shared with the render worker. Source of truth: cloud/CONTRACT.md.

export type Tone = "fun" | "dramatic" | "calm" | "educational";
export type Voice = "female_warm" | "female_bright" | "male_deep" | "male_calm" | "british_female";
export type CaptionStyle = "bold_pop" | "clean" | "karaoke";
export type Platform = "shorts" | "reels" | "tiktok";
export type LengthSec = 20 | 30 | 45 | 60;

export interface Profile {
  niche: string;
  audience: string;
  tone: Tone;
  length_sec: LengthSec;
  voice: Voice;
  caption_style: CaptionStyle;
  platform: Platform;
  language: string;
  channel_name: string;
  notes: string;
}

export interface ScriptSentence {
  text: string;
  visual_query: string;
}

export interface Script {
  hook: string;
  sentences: ScriptSentence[];
  cta: string;
}

export interface Seo {
  title: string;
  description: string;
  hashtags: string[];
  tags: string[];
}

export interface Facts {
  subject: string;
  summary: string;
  source_url: string;
}

export interface Source {
  title?: string;
  url?: string;
  author?: string;
  license?: string;
  provider?: string;
}

export type JobStatus = "queued" | "rendering" | "done" | "failed";

export interface Job {
  id: string;
  idea: string;
  profile: Partial<Profile>;
  status: JobStatus;
  stage: string;
  progress: number;
  script: Script | null;
  seo: Seo | null;
  facts: Facts | null;
  sources: Source[] | null;
  video_url: string | null;
  thumb_url: string | null;
  duration_sec: number | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobListItem {
  id: string;
  idea: string;
  status: JobStatus;
  stage: string;
  progress: number;
  thumb_url: string | null;
  created_at: string;
  title: string | null;
}
