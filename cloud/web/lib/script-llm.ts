import { generateText, Output } from "ai";
import { z } from "zod";
import type { Facts, Profile, Script, Seo } from "./types";

// Plain "provider/model" string -> routed through Vercel AI Gateway.
// Auth: OIDC automatically on Vercel, or AI_GATEWAY_API_KEY anywhere else.
const MODEL = "anthropic/claude-haiku-5.5";
const TIMEOUT_MS = 20_000;

const schema = z.object({
  script: z.object({
    hook: z.string().describe("On-screen hook text, 8 words or fewer"),
    sentences: z
      .array(
        z.object({
          text: z.string().describe("One spoken sentence, 6-14 words"),
          visual_query: z
            .string()
            .describe("2-4 word stock footage search that includes the animal name, e.g. 'snow leopard cub playing'"),
        }),
      )
      .describe("Spoken narration in order. The first sentence is a curiosity hook."),
    cta: z.string().describe("Spoken closing line"),
  }),
  seo: z.object({
    title: z.string().describe("Keyword-first title, 70 characters or fewer"),
    description: z.string().describe("2-4 short lines separated by newlines, including a question for viewers"),
    hashtags: z.array(z.string()).describe("8-12 hashtags, each starting with #"),
    tags: z.array(z.string()).describe("10-15 search tags, no # symbol"),
  }),
});

export function llmConfigured(): boolean {
  return Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
}

const PLATFORM_NAME = { shorts: "YouTube Shorts", reels: "Instagram Reels", tiktok: "TikTok" } as const;

export async function llmScript(
  idea: string,
  facts: Facts,
  extract: string,
  profile: Profile,
): Promise<{ script: Script; seo: Seo }> {
  const words = Math.round(profile.length_sec * 2.5);
  const source = extract.split(/\n==\s*(References|Notes|See also|External links|Further reading)\s*==/i)[0].slice(0, 14_000);

  const { output } = await generateText({
    model: MODEL,
    timeout: TIMEOUT_MS,
    maxRetries: 1,
    output: Output.object({ schema }),
    system: [
      "You write voiceover scripts for short vertical wildlife videos made from real footage.",
      "Use ONLY facts stated in the SOURCE text. Never add a fact, number or claim that is not in it. If the source does not cover the creator's angle, write about what it does cover.",
      "Style: short punchy spoken sentences of 6-14 words each. Plain words a 12-year-old understands. No emojis, no hashtags in the narration, no 'did you know'.",
      "Say units as words (centimeters, kilograms) and ranges as 'X to Y' so a voice can read them.",
      "The first sentence must be a curiosity hook about the animal. End with a short spoken call to action.",
      "Each sentence needs a visual_query: a concrete 2-4 word stock-footage search that always contains the animal's name and matches what is being said.",
      "SEO: keyword-first title of at most 70 characters; description of 2-4 short lines with one question that invites comments; 8-12 hashtags mixing broad (#shorts #animals #wildlife) and specific; 10-15 search tags.",
    ].join("\n"),
    prompt: [
      `Creator's idea: ${idea}`,
      `Subject: ${facts.subject}`,
      `Tone: ${profile.tone}`,
      `Platform: ${PLATFORM_NAME[profile.platform]}`,
      `Channel focus: ${profile.niche}`,
      profile.channel_name ? `Channel name: ${profile.channel_name}` : "",
      profile.notes ? `Creator's notes: ${profile.notes}` : "",
      `Length: ${profile.length_sec} seconds, so the narration (all sentences plus the call to action) must total ${words - 5} to ${words + 5} words.`,
      "",
      "SOURCE:",
      source,
    ]
      .filter((l) => l !== "")
      .join("\n"),
  });

  return output;
}
