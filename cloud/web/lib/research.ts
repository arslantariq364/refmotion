import type { Facts } from "./types";

// Descriptive, non-personal User-Agent as Wikimedia asks of automated clients.
const UA = "WildCut/1.0 (video research tool)";
const API = "https://en.wikipedia.org/w/api.php";

export class ResearchError extends Error {}

export interface Research {
  facts: Facts;
  /** Full plain-text article (with "== Heading ==" lines). Used to write the script; not stored. */
  extract: string;
}

async function getJson(url: string, timeoutMs = 8000): Promise<any> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Api-User-Agent": UA, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Wikipedia responded ${res.status}`);
  return res.json();
}

const STOP = new Set(
  ("a an the of and or for to in on at by with about from into is are was were be do does did why how what when " +
    "where which who whose can could should would will have has had that this these those their its it they them " +
    "so very really most more top best facts fact video videos short shorts reel reels amazing interesting crazy " +
    "weird fun cool things thing you your i my me we our animal animals").split(" "),
);

const stem = (w: string) => w.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/(ies)$/, "y").replace(/(?<=[a-z]{3})e?s$/, "");

function contentWords(idea: string): string[] {
  return idea
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w));
}

async function search(q: string): Promise<string[]> {
  const url = `${API}?action=query&list=search&srnamespace=0&srlimit=6&format=json&formatversion=2&srsearch=${encodeURIComponent(q)}`;
  const data = await getJson(url);
  return (data?.query?.search ?? []).map((r: any) => String(r.title));
}

/** Pick the article whose title is best covered by the words the creator typed. */
export function rankTitles(idea: string, titles: string[]): string[] {
  const ideaStems = new Set(idea.split(/\s+/).map(stem).filter(Boolean));
  const scored = titles.map((title, i) => {
    const words = title.replace(/\(.*?\)/g, "").split(/\s+/).map(stem).filter(Boolean);
    const hit = words.filter((w) => ideaStems.has(w)).length;
    const coverage = words.length ? hit / words.length : 0;
    const penalty = /^(list of|outline of|index of)/i.test(title) || /\(disambiguation\)/i.test(title) ? 5 : 0;
    // full-title matches beat partial ones; longer full matches beat shorter; search order breaks ties
    return { title, score: (coverage === 1 ? 2 + hit : coverage * hit) - penalty - i * 0.01 };
  });
  return scored.sort((a, b) => b.score - a.score).map((s) => s.title);
}

async function loadPage(title: string) {
  const url =
    `${API}?action=query&prop=extracts|pageprops|info&inprop=url&explaintext=1&exsectionformat=wiki` +
    `&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(title)}`;
  const data = await getJson(url, 10000);
  const page = data?.query?.pages?.[0];
  if (!page || page.missing || !page.extract) return null;
  if (page.pageprops && "disambiguation" in page.pageprops) return null;
  return {
    title: String(page.title),
    extract: String(page.extract),
    url: String(page.fullurl ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`),
  };
}

async function loadSummary(title: string): Promise<string | null> {
  try {
    const data = await getJson(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      6000,
    );
    return typeof data?.extract === "string" && data.extract.trim() ? data.extract.trim() : null;
  } catch {
    return null;
  }
}

/**
 * "Red panda" -> "red panda", but "African bush elephant" keeps its capital:
 * we copy whichever casing the article itself uses mid-sentence.
 */
export function spokenSubject(title: string, extract: string): string {
  const clean = title.replace(/\s*\(.*?\)\s*/g, " ").trim();
  const lower = clean.charAt(0).toLowerCase() + clean.slice(1);
  if (lower === clean) return clean;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const count = (s: string) => (extract.match(new RegExp(`(?<=[a-z,] )${esc(s)}`, "g")) ?? []).length;
  return count(lower) >= count(clean) ? lower : clean;
}

export async function research(idea: string): Promise<Research> {
  const words = contentWords(idea);
  const cleaned = words.join(" ") || idea.trim();

  let titles: string[];
  try {
    const queries = [cleaned];
    if (words.length > 2) queries.push(words.slice(0, 2).join(" "));
    const results = await Promise.all(queries.map(search));
    titles = [...new Set(results.flat())];
  } catch {
    throw new ResearchError("We couldn't reach our research source just now. Please try again in a moment.");
  }
  if (titles.length === 0) {
    throw new ResearchError(`We couldn't find anything about "${idea}". Try a simpler idea, like an animal's name.`);
  }

  for (const title of rankTitles(cleaned, titles).slice(0, 3)) {
    let page;
    try {
      page = await loadPage(title);
    } catch {
      throw new ResearchError("We couldn't reach our research source just now. Please try again in a moment.");
    }
    if (!page || page.extract.length < 400) continue;

    const lead = page.extract.split(/\n==/)[0].trim();
    const summary = (await loadSummary(page.title)) ?? lead.split("\n")[0];
    return {
      facts: {
        subject: spokenSubject(page.title, page.extract),
        summary: summary.slice(0, 1500),
        source_url: page.url,
      },
      extract: page.extract,
    };
  }
  throw new ResearchError(`We couldn't find enough facts about "${idea}". Try a more specific animal or topic.`);
}
