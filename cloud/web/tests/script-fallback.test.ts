import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fallbackScript, fallbackSeo, shorten, speakable, sentencesFrom } from "../lib/script-fallback";
import { conform } from "../lib/script";
import { rankTitles, spokenSubject } from "../lib/research";
import { DEFAULT_PROFILE, normalizeProfile } from "../lib/profile";
import type { Facts, LengthSec } from "../lib/types";

const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", `${name}.txt`), "utf8");
const wc = (s: string) => s.trim().split(/\s+/).length;

const SUBJECTS: { file: string; title: string; subject: string }[] = [
  { file: "Red_panda", title: "Red panda", subject: "red panda" },
  { file: "Snow_leopard", title: "Snow leopard", subject: "snow leopard" },
];

for (const { file, title, subject } of SUBJECTS) {
  const extract = fixture(file);
  const facts: Facts = {
    subject: spokenSubject(title, extract),
    summary: extract.split("\n")[0],
    source_url: `https://en.wikipedia.org/wiki/${file}`,
  };

  test(`${subject}: subject is spoken in lower case`, () => {
    assert.equal(facts.subject, subject);
  });

  for (const length_sec of [20, 30, 45, 60] as LengthSec[]) {
    test(`${subject}: ${length_sec}s script fits the contract`, () => {
      const profile = { ...DEFAULT_PROFILE, length_sec };
      const raw = fallbackScript(facts, extract, profile);
      const { script, seo } = conform(raw, fallbackSeo(facts, raw, profile), facts);

      assert.ok(wc(script.hook) <= 8, `hook too long: ${script.hook}`);
      assert.ok(script.sentences.length >= 3);
      assert.match(script.sentences[0].text, new RegExp(subject, "i"), "first sentence names the animal");
      assert.ok(script.cta.length > 0);

      for (const s of script.sentences) {
        assert.ok(wc(s.text) >= 5 && wc(s.text) <= 21, `bad sentence length (${wc(s.text)}): ${s.text}`);
        assert.match(s.text, /^[A-Z].*[.!?]$/, `not a full sentence: ${s.text}`);
        assert.doesNotMatch(s.text, /[()\[\]"–]|==/, `unclean text: ${s.text}`);
        assert.doesNotMatch(s.text, /\b\d+\s?(cm|kg|km|m)\b/, `unit not spelled out: ${s.text}`);
        assert.ok(s.visual_query.includes(subject), `visual_query lacks subject: ${s.visual_query}`);
        assert.ok(wc(s.visual_query) <= 6);
      }

      // every fact line must come from the source article (grounding)
      const flat = extract.replace(/\s*\([^()]*\)/g, "").replace(/\s+/g, " ");
      for (const s of script.sentences.slice(1)) {
        const probe = s.text.replace(/[.!?]$/, "").split(/\s+/).slice(-4).join(" "); // the tail survives the It/name swap at the start
        const loose = probe.replace(/ to /g, "–").replace(/ (centi|kilo)?(meter|gram)s?/g, "");
        assert.ok(
          flat.includes(probe) || flat.includes(loose) || /\d/.test(probe),
          `sentence not found in source: ${s.text}`,
        );
      }

      const words = wc([...script.sentences.map((s) => s.text), script.cta].join(" "));
      const target = length_sec * 2.5;
      assert.ok(words >= target * 0.8 && words <= target * 1.15, `${words} words for a ${target}-word target`);

      assert.ok(seo.title.length <= 70 && seo.title.toLowerCase().startsWith(subject));
      const lines = seo.description.split("\n");
      assert.ok(lines.length >= 2 && lines.length <= 4);
      assert.ok(seo.description.includes("?"), "description asks a question");
      assert.ok(seo.hashtags.length >= 8 && seo.hashtags.length <= 12);
      assert.ok(seo.hashtags.every((h) => /^#[a-z0-9_]+$/.test(h)));
      assert.ok(seo.tags.length >= 10 && seo.tags.length <= 15);
    });
  }
}

test("skips taxonomy and reference sections", () => {
  const s = sentencesFrom("Intro sentence here.\n== Taxonomy ==\nBoring name stuff.\n=== Phylogeny ===\nStill boring.\n== Behaviour ==\nIt climbs trees.");
  assert.deepEqual(s.map((x) => x.text), ["Intro sentence here.", "It climbs trees."]);
});

test("shorten cuts at a clause boundary or gives up", () => {
  assert.equal(
    shorten("It is not closely related to the giant panda, which is a bear, though both possess elongated wrist bones used for grasping bamboo."),
    "It is not closely related to the giant panda, which is a bear.",
  );
  assert.equal(shorten("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen."), null);
});

test("speakable spells out ranges and units", () => {
  assert.equal(speakable("It weighs 3.2–9.4 kg."), "It weighs 3.2 to 9.4 kilograms.");
  assert.equal(speakable("It has a 28–48.5 cm tail."), "It has a 28 to 48.5 centimeter tail.");
});

test("rankTitles prefers the title the idea actually names", () => {
  assert.equal(rankTitles("snow leopards long tails", ["Leopard", "Tiger", "Snow leopard"])[0], "Snow leopard");
});

test("normalizeProfile fills defaults and rejects junk", () => {
  const p = normalizeProfile({ tone: "angry", length_sec: "45", notes: "x".repeat(900) });
  assert.equal(p.tone, "fun");
  assert.equal(p.length_sec, 45);
  assert.equal(p.notes.length, 400);
});
