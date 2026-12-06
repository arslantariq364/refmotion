import { fallbackScript, fallbackSeo } from "./script-fallback";
import { llmConfigured, llmScript } from "./script-llm";
import type { Facts, Profile, Script, Seo } from "./types";

export type Writer = "llm" | "fallback";

const wc = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
const tidy = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim() : "");

/** Force any writer's output into the exact shape and limits of the contract. */
export function conform(script: Script, seo: Seo, facts: Facts): { script: Script; seo: Seo } {
  const subject = facts.subject.toLowerCase();
  const subjectKey = subject.split(/\s+/).pop()!;

  const sentences = (script.sentences ?? [])
    .map((s) => {
      const text = tidy(s.text);
      let q = tidy(s.visual_query).toLowerCase().replace(/[^a-z0-9\s'-]/g, "");
      if (!q.includes(subjectKey)) q = `${subject} ${q}`.trim();
      q = q.split(/\s+/).slice(0, 6).join(" ");
      return { text, visual_query: q || subject };
    })
    .filter((s) => s.text.length > 0);

  const hook = tidy(script.hook).split(/\s+/).slice(0, 8).join(" ");

  let title = tidy(seo.title);
  if (title.length > 70) title = title.slice(0, 70).replace(/\s+\S*$/, "");

  const hashtags = [
    ...new Set(
      (seo.hashtags ?? [])
        .map((h) => `#${tidy(h).toLowerCase().replace(/[^a-z0-9_]/g, "")}`)
        .filter((h) => h.length > 1),
    ),
  ].slice(0, 12);

  const tags = [...new Set((seo.tags ?? []).map((t) => tidy(t).replace(/^#/, "").toLowerCase()).filter(Boolean))].slice(0, 15);

  const description = String(seo.description ?? "")
    .split(/\n+/)
    .map(tidy)
    .filter(Boolean)
    .slice(0, 4)
    .join("\n");

  return {
    script: { hook, sentences, cta: tidy(script.cta) },
    seo: { title, description, hashtags, tags },
  };
}

function usable(script: Script, seo: Seo, profile: Profile): boolean {
  const words = wc([...script.sentences.map((s) => s.text), script.cta].join(" "));
  const target = profile.length_sec * 2.5;
  return (
    script.sentences.length >= 3 &&
    script.hook.length > 0 &&
    script.cta.length > 0 &&
    words >= target * 0.6 &&
    words <= target * 1.35 &&
    seo.title.length > 0 &&
    seo.description.length > 0 &&
    seo.hashtags.length >= 3 &&
    seo.tags.length >= 3
  );
}

export async function writeScript(
  idea: string,
  facts: Facts,
  extract: string,
  profile: Profile,
): Promise<{ script: Script; seo: Seo; writer: Writer }> {
  if (llmConfigured()) {
    try {
      const raw = await llmScript(idea, facts, extract, profile);
      const out = conform(raw.script, raw.seo, facts);
      if (usable(out.script, out.seo, profile)) return { ...out, writer: "llm" };
      console.warn("[script] LLM output failed checks; using built-in writer");
    } catch (err) {
      console.warn("[script] LLM unavailable; using built-in writer:", err instanceof Error ? err.message : err);
    }
  }
  const script = fallbackScript(facts, extract, profile);
  const seo = fallbackSeo(facts, script, profile);
  return { ...conform(script, seo, facts), writer: "fallback" };
}
