import type { Facts, Platform, Profile, Script, ScriptSentence, Seo, Tone } from "./types";

// Deterministic script writer. No model involved: it selects the most
// video-worthy sentences from the researched article, so every spoken claim
// is a sentence that already exists in the source.

const WORDS_PER_SEC = 2.5;
const MAX_WORDS = 18;

const SKIP_SECTIONS =
  /^(etymology|taxonomy|taxonomy and .*|.*phylogen.*|.*classification.*|naming|names?|subspecies.*|evolution.*|fossil.*|genomics|genetics|references|notes|see also|external links|further reading|bibliography|citations|sources|footnotes|explanatory notes|in (popular )?culture|cultural .*|.*heraldry.*|gallery|literature|history|research|in captivity)$/i;

const DULL =
  /\b(genus|subspecies|clade|taxon|taxonom|phylogen|binomial|linnaeus|etymolog|holotype|specimen|synonym|nomenclat|described (by|in|as)|was (formally|first|scientifically) described|classified|the name|is derived from|derives from|named (after|by|for)|according to|researchers?|scientists?|zoologists?|naturalists?|stud(y|ies)|survey|published|proposed|suggested|iucn|red list|cites|appendix|et al|university|museum|journal|genetic(ally)?|genom|dna|mitochondri|haplotype|lineage|diverged|sister|intromission|copulat\w*|oestrus|estrus|genital\w*|penis|testes|scrotum|faeces|feces|urine|semen|anal glands?|patients?|antidote|monotypic|family [A-Z][a-z]+idae)\b/i;

const WEAK_START =
  /^(this|these|those|however|moreover|furthermore|additionally|in addition|also|thus|therefore|both|such|another|other|some authors|there (is|are|was|were)|he|she|his|her|one|their|the (species|females?|males?|animals?|latter|former|two|three|results?|area|region|population)|throughout this|within this|when it is|as of|in \d{4}|between \d{4}|from \d{4}|by \d{4}|since \d{4}|during the \d{4})\b/i;

const ABBREV = /\b(e\.g|i\.e|c|ca|cf|approx|est|vs|sp|spp|subsp|var|St|Mt|Dr|Mr|Mrs|Prof|No|U\.S|U\.K|Jr|Sr)\.$/;

const UNITS = /\b\d[\d,.]*\s?(kg|g|lb|km\/h|mph|km|m|cm|mm|ft|in|metres?|meters?|miles?|feet|years?|months?|days?|hours?|minutes?|%|percent|times|million|billion|thousand|°)/i;
const SUPERLATIVE =
  /\b(largest|biggest|smallest|fastest|slowest|tallest|longest|heaviest|strongest|loudest|oldest|deepest|highest|rarest|deadliest|only|most|least|up to|more than|as much as|as many as|unique|unusual|record|never|always|entire|can |able to|capable of|known (for|to)|unlike|despite|even though|almost|nearly|exclusively)\b/i;
const CONTRAST = /\b(not|cannot|never|but|despite|although|though|unlike|instead|rather than|even|however)\b/i;
const JARGON =
  /\b(microhabitats?|ossified|hyoid|intermittently|compris\w+|estimated|recorded|potential|individuals|home ranges?|densit(y|ies)|per 100|km2|crepuscular|ungulates?|morpholog\w+|respectively|approximately|et cetera|skin absorption|substrate|taxa)\b/i;
const VIVID =
  /\b(hunt|prey|predator|eat|feed|diet|sleep|climb|swim|dive|jump|leap|run|sprint|fly|glide|tail|fur|coat|teeth|tooth|claw|paw|tongue|eye|ear|nose|cub|kit|calf|pup|chick|young|born|birth|night|nocturnal|solitary|mate|speed|venom|poison|camouflage|migrat|hibernat|communicat|roar|call|sing|whistle|scent|territory|endangered|threatened|extinct|habitat|bamboo)\w*/i;

export interface Candidate {
  text: string;
  index: number;
  score: number;
  lead: boolean;
}

const wc = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

function cleanText(raw: string): string {
  let t = raw;
  // nested parentheticals: unit conversions, Latin names, pronunciation
  for (let i = 0; i < 3; i++) t = t.replace(/\s*\([^()]*\)/g, "");
  return t
    .replace(/\[[^\]]*\]/g, "")
    .replace(/,\s*(?:also|sometimes|commonly|formerly|otherwise)?\s*(?:known|called|referred to)(?: simply)? as [^,.;]+,/gi, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/,\s*,/g, ",")
    .replace(/[ \t]+/g, " ");
}

/** Split the article into sentences, dropping sections that make poor narration. */
export function sentencesFrom(extract: string): { text: string; lead: boolean }[] {
  const out: { text: string; lead: boolean }[] = [];
  let skip = false;
  let skipDepth = 0;
  let lead = true;

  for (const rawLine of extract.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^(=+)\s*(.*?)\s*=+$/);
    if (heading) {
      lead = false;
      const depth = heading[1].length;
      // a skipped section also hides its sub-sections
      if (skip && depth > skipDepth) continue;
      skip = SKIP_SECTIONS.test(heading[2]);
      skipDepth = depth;
      continue;
    }
    if (skip) continue;

    const parts = cleanText(line).split(/(?<=[.!?])\s+(?=[A-Z"])/);
    let buf = "";
    for (const part of parts) {
      buf = buf ? `${buf} ${part}` : part;
      if (ABBREV.test(buf)) continue; // "c. 1900" style false split
      out.push({ text: buf.trim(), lead });
      buf = "";
    }
    if (buf.trim()) out.push({ text: buf.trim(), lead });
  }
  return out;
}

/** Trim a sentence to <= MAX_WORDS at a clause boundary. Returns null if it can't be done cleanly. */
export function shorten(sentence: string): string | null {
  let s = sentence.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  if (wc(s) <= MAX_WORDS) return `${s}.`;

  const cuts = [/;\s/, /,\s(?:which|whereas|while|although|though|but|and|with|as|so|making|allowing|where|when|because|since|including|especially|particularly)\s/i, /\s(?:because|although|whereas)\s/i];
  for (const cut of cuts) {
    // prefer the latest boundary that still fits, so we keep as much as possible
    const matches = [...s.matchAll(new RegExp(cut.source, cut.flags.includes("g") ? cut.flags : cut.flags + "g"))];
    for (const m of matches.reverse()) {
      const head = s.slice(0, m.index).trim();
      if (wc(head) <= MAX_WORDS && wc(head) >= 6) return `${head}.`;
    }
  }
  return null;
}

function looksBroken(s: string): boolean {
  if (/["“”:]/.test(s)) return true;
  if (/[^.!?]$/.test(s)) return true;
  if (!/^[A-Z]/.test(s)) return true;
  if (/\d{4}/.test(s) && /\b(1[5-9]\d\d|20\d\d)\b/.test(s)) return true; // dated history, not animal facts
  if (/[=<>{}|]/.test(s)) return true;
  // dangling endings left behind by trimming
  if (/\b(and|or|the|a|an|of|to|in|with|by|for|as|than|its|their|is|are|was|were)\.$/i.test(s)) return true;
  return false;
}

export function scoreCandidates(extract: string, subject: string): Candidate[] {
  const subjectWords = new Set(subject.toLowerCase().split(/\s+/));
  const subjectRe = new RegExp(`\\b${esc(subject)}s?\\b`, "i");
  const seen = new Set<string>();
  const out: Candidate[] = [];

  sentencesFrom(extract).forEach((raw, index) => {
    if (wc(raw.text) < 6 || wc(raw.text) > 40) return;
    if (WEAK_START.test(raw.text) || DULL.test(raw.text)) return;
    if (/^(In|At|On|From|Across) [A-Z]/.test(raw.text)) return; // one place's local detail
    // outside the intro, a sentence must clearly be about our animal
    if (!raw.lead && !/^(It|Its) /.test(raw.text) && !subjectRe.test(raw.text)) return;
    const text = shorten(raw.text);
    if (!text || wc(text) < 6 || looksBroken(text)) return;
    const key = text.toLowerCase().slice(0, 40);
    if (seen.has(key)) return;
    seen.add(key);

    let score = 0;
    if (UNITS.test(text)) score += 2.5;
    else if (/\d/.test(text)) score += 1.5;
    if (SUPERLATIVE.test(text)) score += 2.5;
    if (CONTRAST.test(text)) score += 1.5;
    score -= (text.match(new RegExp(JARGON.source, "gi"))?.length ?? 0) * 2;
    score -= (text.match(/\d\s?[–-]\s?\d/g)?.length ?? 0) * 1; // ranges are a mouthful aloud
    const vivid = text.match(new RegExp(VIVID.source, "gi"))?.length ?? 0;
    score += Math.min(vivid, 3) * 1.2;
    if (raw.lead) score += 3;
    if (index === 0) score += 3; // the defining sentence orients the viewer
    const n = wc(text);
    if (n >= 8 && n <= 14) score += 1.5;
    if (n > 16) score -= 1;
    // lots of capitalised words usually means places, people and institutions
    const caps = text
      .split(/\s+/)
      .slice(1)
      .filter((w) => /^[A-Z]/.test(w) && !subjectWords.has(w.toLowerCase())).length;
    score -= Math.max(0, caps - 1) * 1.2;
    if ((text.match(/,/g)?.length ?? 0) > 2) score -= 1.5; // lists read badly aloud
    if (score <= 0 && !raw.lead) return;

    out.push({ text, index, score, lead: raw.lead });
  });
  return out;
}

const stems = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z\s]/g, "")
      .split(/\s+/)
      .filter((w) => w.length > 3)
      .map((w) => w.replace(/(ing|ed|es|s)$/, "")),
  );

function overlap(a: string, b: string): number {
  const A = stems(a);
  const B = stems(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / Math.min(A.size, B.size);
}

const ACTIONS: [RegExp, string][] = [
  [/\b(cubs?|kits?|pups?|calf|calves|chicks?|young|offspring|born|birth|litter|mother)\b/i, "baby"],
  [/\b(eats?|eating|feeds?|feeding|diet|bamboo|grazes?|forag\w+|leaves|fruit)\b/i, "eating"],
  [/\b(hunts?|hunting|prey|ambush\w*|stalks?|kills?|predator)\b/i, "hunting"],
  [/\b(climb\w*|arboreal|trees?|branch\w*|canopy)\b/i, "climbing tree"],
  [/\b(swim\w*|div(e|es|ing)|aquatic|underwater)\b/i, "swimming"],
  [/\b(fl(y|ies|ying)|flight|wings?|glid\w+|soar\w*)\b/i, "flying"],
  [/\b(runs?|running|sprint\w*|speeds?|fastest|gallop\w*|chase\w*)\b/i, "running"],
  [/\b(jumps?|jumping|leaps?|leaping)\b/i, "jumping"],
  [/\b(sleeps?|sleeping|rests?|resting|hibernat\w+)\b/i, "sleeping"],
  [/\b(nocturnal|night|dusk|dawn|crepuscular)\b/i, "at night"],
  [/\b(snow|ice|arctic|cold|winter|glacier)\b/i, "in snow"],
  [/\b(mountains?|alpine|cliffs?|rocky|slopes?)\b/i, "on mountain"],
  [/\b(forests?|jungle|rainforest|woodland)\b/i, "in forest"],
  [/\b(tails?)\b/i, "tail"],
  [/\b(fur|coat|stripes?|spots?|feathers?|plumage|skin|scales?|colou?r\w*)\b/i, "close up"],
  [/\b(eyes?|ears?|face|muzzle|teeth|tooth|jaws?|nose|whiskers|tongue|beak)\b/i, "face close up"],
  [/\b(claws?|paws?|feet|foot|thumbs?|wrist)\b/i, "paws"],
  [/\b(herds?|packs?|groups?|flocks?|colon(y|ies)|social|together|pairs?)\b/i, "group"],
  [/\b(endangered|threat\w*|poach\w+|habitat loss|population|declin\w+|extinct\w*|conservation)\b/i, "in the wild"],
];
const LAND_SHOTS = ["close up", "walking", "in the wild", "portrait"];
const WATER_SHOTS = ["close up", "swimming", "underwater", "in the ocean"];

/** Sea creatures don't walk: choose generic shots that match how the animal moves. */
export function defaultShots(extract: string): string[] {
  const water = extract.match(/\b(marine|aquatic|ocean|sea|swim\w*|fins?|gills?)\b/gi)?.length ?? 0;
  const land = extract.match(/\b(forests?|trees?|walk\w*|legs?|grass\w*|mountains?|burrows?)\b/gi)?.length ?? 0;
  return water > land * 1.5 ? WATER_SHOTS : LAND_SHOTS;
}

export function visualQuery(
  sentence: string,
  subject: string,
  i: number,
  used: Set<string>,
  DEFAULT_SHOTS: string[] = LAND_SHOTS,
): string {
  const base = subject.toLowerCase();
  for (const [re, shot] of ACTIONS) {
    if (re.test(sentence)) {
      const q = `${base} ${shot}`;
      if (!used.has(q)) {
        used.add(q);
        return q;
      }
    }
  }
  const q = `${base} ${DEFAULT_SHOTS[i % DEFAULT_SHOTS.length]}`;
  used.add(q);
  return q;
}

const UNIT_WORDS: [RegExp, string][] = [
  [/(\d)\s?km2\b/g, "$1 square kilometers"],
  [/(\d)\s?km\/h\b/g, "$1 kilometers per hour"],
  [/(\d)\s?mph\b/g, "$1 miles per hour"],
  [/(\d)\s?km\b/g, "$1 kilometers"],
  [/(\d)\s?cm\b/g, "$1 centimeters"],
  [/(\d)\s?mm\b/g, "$1 millimeters"],
  [/(\d)\s?kg\b/g, "$1 kilograms"],
  [/(\d)\s?g\b/g, "$1 grams"],
  [/(\d)\s?m\b/g, "$1 meters"],
  [/(\d)\s?lb\b/g, "$1 pounds"],
  [/(\d)\s?ft\b/g, "$1 feet"],
  [/(\d)\s?%/g, "$1 percent"],
  [/(\d)\s?°C\b/g, "$1 degrees Celsius"],
  [/(\d)\s?°F\b/g, "$1 degrees Fahrenheit"],
];

/** Make a sentence read well aloud (and in captions): "51–63 cm" -> "51 to 63 centimeters". */
export function speakable(text: string): string {
  let t = text.replace(/(\d)\s?[–—-]\s?(\d)/g, "$1 to $2");
  for (const [re, word] of UNIT_WORDS) t = t.replace(re, word);
  // "a 28 to 48 centimeters tail" -> "a 28 to 48 centimeter tail"
  t = t.replace(/\b(an? [\d.,]+(?: to [\d.,]+)?) (centi|kilo|milli)?(meter|gram)s (?=[a-z])/g, "$1 $2$3 ");
  return t.replace(/\bmetres\b/g, "meters").replace(/\bkilometres\b/g, "kilometers").replace(/\bcentimetres\b/g, "centimeters");
}

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SPOKEN_HOOKS: Record<Tone, (s: string) => string> = {
  fun: (s) => `The ${s} is way stranger than you think.`,
  dramatic: (s) => `Almost nobody knows the truth about the ${s}.`,
  calm: (s) => `Take a quiet moment to meet the ${s}.`,
  educational: (s) => `Here is what makes the ${s} so remarkable.`,
};

const SCREEN_HOOKS: Record<Tone, (s: string) => string> = {
  fun: (s) => `${s}: stranger than you think`,
  dramatic: (s) => `The truth about the ${s}`,
  calm: (s) => `Meet the ${s}`,
  educational: (s) => `What makes the ${s} remarkable`,
};

const PLATFORM_TAG: Record<Platform, string[]> = {
  shorts: ["#shorts"],
  reels: ["#reels", "#explore"],
  tiktok: ["#fyp", "#learnontiktok"],
};

function cta(profile: Profile, subject: string): string {
  const who = profile.channel_name ? `Follow ${profile.channel_name}` : "Follow";
  switch (profile.tone) {
    case "dramatic":
      return `${who} for more secrets of the wild.`;
    case "calm":
      return `${who} for more quiet moments from the wild.`;
    case "educational":
      return `${who} to learn about a new animal every day.`;
    default:
      return `${who} for more wild facts like these.`;
  }
}

/** Fit an on-screen hook into 8 words. */
function screenHook(tone: Tone, subject: string): string {
  const display = titleCase(subject);
  let hook = SCREEN_HOOKS[tone](display);
  if (wc(hook) > 8) hook = `Meet the ${display}`;
  if (wc(hook) > 8) hook = display.split(/\s+/).slice(0, 8).join(" ");
  return cap(hook);
}

export function fallbackScript(facts: Facts, extract: string, profile: Profile): Script {
  const subject = facts.subject;
  const budget = Math.round(profile.length_sec * WORDS_PER_SEC);
  const spokenHook = SPOKEN_HOOKS[profile.tone](subject);
  const closing = cta(profile, subject);
  let remaining = budget - wc(spokenHook) - wc(closing);

  let candidates = scoreCandidates(extract, subject);
  if (candidates.length < 3) {
    // very short article: fall back to the summary so we still say something true
    candidates = scoreCandidates(facts.summary, subject);
  }

  const ranked = [...candidates].sort((a, b) => b.score - a.score);
  const picked: Candidate[] = [];
  const maxMeasured = Math.max(2, Math.floor(budget / 40));
  let measured = 0;
  for (const c of ranked) {
    c.text = speakable(c.text);
    const n = wc(c.text);
    if (n > remaining + 4) continue;
    const isMeasure = UNITS.test(c.text) || /\d/.test(c.text);
    if (isMeasure && measured >= maxMeasured) continue;
    if (isMeasure) measured++;
    if (picked.some((p) => overlap(p.text, c.text) > 0.5)) continue;
    picked.push(c);
    remaining -= n;
    if (remaining <= 3) break;
  }
  picked.sort((a, b) => a.index - b.index);

  const used = new Set<string>();
  const shots = defaultShots(extract);
  const sentences: ScriptSentence[] = [
    { text: spokenHook, visual_query: visualQuery("", subject, 0, used, shots) },
  ];

  let lastStartedWithIt = false;
  picked.forEach((c, i) => {
    let text = c.text;
    const startsWithSubject = new RegExp(`^The ${esc(subject)} `, "i").test(text);
    const startsWithIt = /^It /.test(text);
    if (i > 0 && startsWithSubject && !lastStartedWithIt) {
      // the hook just named the animal; avoid saying its full name in every line
      text = text.replace(new RegExp(`^The ${esc(subject)} `, "i"), "It ");
      lastStartedWithIt = true;
    } else if (startsWithIt && lastStartedWithIt) {
      text = text.replace(/^It /, `The ${subject} `);
      lastStartedWithIt = false;
    } else {
      lastStartedWithIt = startsWithIt;
    }
    sentences.push({ text, visual_query: visualQuery(c.text, subject, i + 1, used, shots) });
  });

  return { hook: screenHook(profile.tone, subject), sentences, cta: closing };
}

export function fallbackSeo(facts: Facts, script: Script, profile: Profile): Seo {
  const subject = facts.subject;
  const display = titleCase(subject);
  const lower = subject.toLowerCase();
  const compact = lower.replace(/[^a-z0-9]/g, "");
  const lastWord = lower.split(/\s+/).pop()!.replace(/[^a-z0-9]/g, "");
  const factCount = Math.max(script.sentences.length - 1, 1);

  const titles = [
    `${display} Facts: ${factCount} Things You Didn't Know`,
    `${display} Facts You Didn't Know`,
    `${display} Facts`,
    display,
  ];
  const title = (titles.find((t) => t.length <= 70) ?? display).slice(0, 70);

  const firstFact = script.sentences[1]?.text ?? facts.summary.split(/(?<=\.)\s/)[0];
  const description = [
    `${display} facts in ${profile.length_sec} seconds, with real wildlife footage.`,
    firstFact,
    `Which ${lower} fact surprised you most? Tell us in the comments.`,
    `Source: Wikipedia. ${profile.channel_name ? `Follow ${profile.channel_name} for more.` : "Follow for more animal facts."}`,
  ].join("\n");

  const hashtags = [
    ...PLATFORM_TAG[profile.platform],
    `#${compact}`,
    `#${compact}facts`,
    ...(lastWord && lastWord !== compact ? [`#${lastWord}`] : []),
    "#animals",
    "#wildlife",
    "#animalfacts",
    "#nature",
    "#wildanimals",
    "#didyouknow",
    "#facts",
  ];

  const tags = [
    `${lower} facts`,
    lower,
    `${lower} video`,
    `${lower} in the wild`,
    `facts about the ${lower}`,
    `${lower} for kids`,
    `${lower} documentary`,
    ...(lastWord && lastWord !== lower ? [`${lastWord} facts`] : []),
    "animal facts",
    "wildlife facts",
    "amazing animals",
    "nature shorts",
    "animal shorts",
    "did you know animals",
  ];

  return {
    title,
    description,
    hashtags: [...new Set(hashtags)].slice(0, 12),
    tags: [...new Set(tags)].slice(0, 15),
  };
}
