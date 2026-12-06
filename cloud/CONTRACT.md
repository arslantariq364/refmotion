# WildCut cloud — shared contract (web <-> render worker)

Product: creator types an idea (e.g. "snow leopards"), app researches real facts, writes a
short-form script, finds REAL (non-AI) licensed footage, generates a voiceover, and renders a
well-edited 9:16 short with word-synced captions plus SEO title/description/hashtags.
No login yet: each browser gets an anonymous `client_id` (uuid in localStorage).

## Layout (all inside the refmotion repo)
- `cloud/web/`     Next.js app (UI + API routes), deployed on Vercel. Owner: web agent.
- `cloud/worker/`  Python render pipeline. Owner: worker agent.
- `.github/workflows/render.yml`  runs the worker. Owner: worker agent.
- `cloud/db/schema.sql`  Postgres (Neon) schema — already applied. Do not change without need.

## Flow
1. Web `POST /api/jobs {client_id, idea, profile}`:
   researches facts (Wikipedia REST, keyless), writes `script` + `seo` (LLM if available,
   deterministic fallback otherwise), inserts a `jobs` row with status `queued`, then triggers
   the GitHub workflow: `POST https://api.github.com/repos/$GITHUB_REPO/actions/workflows/render.yml/dispatches`
   body `{"ref":"main","inputs":{"job_id":"<uuid>"}}`, header `Authorization: Bearer $GITHUB_DISPATCH_TOKEN`.
2. Workflow runs `python cloud/worker/render.py --job-id <uuid>` with env
   `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN`, optional `PEXELS_API_KEY`, `PIXABAY_API_KEY`.
3. Worker reads the row, sets status `rendering`, updates `stage`/`progress`/`updated_at` as it goes,
   uploads the mp4 + jpg thumbnail to Vercel Blob (HTTP PUT https://blob.vercel-storage.com/<path>,
   `Authorization: Bearer $BLOB_READ_WRITE_TOKEN`, header `x-api-version: 7`, public access; response JSON has `url`),
   then sets `video_url`, `thumb_url`, `duration_sec`, `sources`, status `done`, progress 100.
   On any failure: status `failed`, `error` = short human-readable message.
4. Web polls `GET /api/jobs/<id>` every few seconds and shows stage/progress, then the video,
   a download button, and copyable SEO fields.

## jobs.profile (onboarding answers, all optional, web supplies defaults)
```json
{ "niche": "animals", "audience": "general", "tone": "fun|dramatic|calm|educational",
  "length_sec": 30, "voice": "female_warm|female_bright|male_deep|male_calm|british_female",
  "caption_style": "bold_pop|clean|karaoke", "platform": "shorts|reels|tiktok",
  "language": "en", "channel_name": "", "notes": "" }
```
Voice ids map in the worker to Kokoro voices: female_warm=af_heart, female_bright=af_bella,
male_deep=am_adam, male_calm=am_michael, british_female=bf_emma.

## jobs.script (written by web, consumed by worker)
```json
{ "hook": "short on-screen hook, <= 8 words",
  "sentences": [ { "text": "spoken sentence", "visual_query": "2-4 word footage search, e.g. 'snow leopard walking'" } ],
  "cta": "spoken closing line" }
```
The spoken narration is: every sentences[].text in order, then cta. The first sentence must be a
strong spoken hook. Target ~2.5 words/sec, so length_sec 30 ≈ 70-80 words total.
`facts.subject` holds the canonical animal/topic name (worker uses it as the fallback footage query).

## jobs.seo
```json
{ "title": "<= 70 chars", "description": "2-4 lines", "hashtags": ["#snowleopard"], "tags": ["snow leopard facts"] }
```

## Stage labels the worker writes (web just displays the string)
"Finding real footage" (5-30) → "Recording voiceover" (30-50) → "Editing & captions" (50-90) → "Uploading" (90-99) → "Done" (100)
