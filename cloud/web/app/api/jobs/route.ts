import { NextResponse } from "next/server";
import { isUuid, sql, STALE_MINUTES } from "@/lib/db";
import { DispatchError, dispatchRender } from "@/lib/dispatch";
import { normalizeProfile } from "@/lib/profile";
import { research, ResearchError } from "@/lib/research";
import { writeScript } from "@/lib/script";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_ACTIVE = 3;
const MAX_PER_DAY = 20;

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return fail(400, "That request didn't look right. Please try again.");
  }

  const clientId = body?.client_id;
  if (!isUuid(clientId)) return fail(400, "Something's off with this browser's saved ID. Refresh the page and try again.");

  const idea = typeof body?.idea === "string" ? body.idea.replace(/\s+/g, " ").trim() : "";
  if (idea.length < 2) return fail(400, "Type what your video is about, like \"snow leopards\".");
  if (idea.length > 200) return fail(400, "That idea is a little long. Keep it under 200 characters.");

  const profile = normalizeProfile(body?.profile);

  try {
    // Jobs whose render died silently shouldn't count against the limit.
    await sql`
      update jobs set status = 'failed', stage = 'Failed', error = 'Render timed out', updated_at = now()
      where client_id = ${clientId} and status in ('queued', 'rendering')
        and updated_at < now() - make_interval(mins => ${STALE_MINUTES})`;

    const [counts] = await sql`
      select
        count(*) filter (where status in ('queued', 'rendering'))::int as active,
        count(*) filter (where created_at > now() - interval '24 hours')::int as today
      from jobs where client_id = ${clientId}`;
    if (counts.active >= MAX_ACTIVE) {
      return fail(429, `You already have ${MAX_ACTIVE} videos being made. Wait for one to finish, then try again.`);
    }
    if (counts.today >= MAX_PER_DAY) {
      return fail(429, `You've reached today's limit of ${MAX_PER_DAY} videos. Come back tomorrow.`);
    }
  } catch (err) {
    console.error("[jobs] db error", err);
    return fail(500, "We couldn't reach the database. Please try again in a moment.");
  }

  let found;
  try {
    found = await research(idea);
  } catch (err) {
    if (err instanceof ResearchError) return fail(422, err.message);
    console.error("[jobs] research error", err);
    return fail(502, "Research failed unexpectedly. Please try again.");
  }

  const { script, seo, writer } = await writeScript(idea, found.facts, found.extract, profile);
  if (script.sentences.length < 3) {
    return fail(422, `We couldn't find enough solid facts about "${idea}". Try a more specific animal.`);
  }

  let id: string;
  try {
    const [row] = await sql`
      insert into jobs (client_id, idea, profile, status, stage, progress, script, seo, facts)
      values (${clientId}, ${idea}, ${JSON.stringify(profile)}::jsonb, 'queued', 'Queued', 0,
              ${JSON.stringify(script)}::jsonb, ${JSON.stringify(seo)}::jsonb, ${JSON.stringify(found.facts)}::jsonb)
      returning id`;
    id = row.id;
  } catch (err) {
    console.error("[jobs] insert error", err);
    return fail(500, "We couldn't save your video. Please try again in a moment.");
  }

  try {
    await dispatchRender(id);
  } catch (err) {
    const reason = err instanceof DispatchError ? err.message : "something unexpected went wrong";
    console.error("[jobs] dispatch error", id, err);
    const message = `Your script is ready, but the video couldn't start rendering: ${reason}.`;
    await sql`
      update jobs set status = 'failed', stage = 'Failed', error = ${message}, updated_at = now()
      where id = ${id}`.catch(() => {});
  }

  return NextResponse.json({ id, writer }, { status: 201 });
}

export async function GET(req: Request) {
  const clientId = new URL(req.url).searchParams.get("client_id");
  if (!isUuid(clientId)) return fail(400, "Missing or invalid client_id.");

  try {
    await sql`
      update jobs set status = 'failed', stage = 'Failed', error = 'Render timed out', updated_at = now()
      where client_id = ${clientId} and status in ('queued', 'rendering')
        and updated_at < now() - make_interval(mins => ${STALE_MINUTES})`;

    const rows = await sql`
      select id, idea, status, stage, progress, thumb_url, created_at, seo->>'title' as title
      from jobs where client_id = ${clientId}
      order by created_at desc limit 50`;
    return NextResponse.json({ jobs: rows }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[jobs] list error", err);
    return fail(500, "We couldn't load your videos. Please try again in a moment.");
  }
}
