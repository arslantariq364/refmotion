import { isUuid, sql, STALE_MINUTES } from "./db";
import type { Job } from "./types";

/** Read one job. Lazily fails it first if its render has gone silent for too long. */
export async function getJob(id: string): Promise<Job | null> {
  if (!isUuid(id)) return null;
  await sql`
    update jobs set status = 'failed', stage = 'Failed', error = 'Render timed out', updated_at = now()
    where id = ${id} and status in ('queued', 'rendering')
      and updated_at < now() - make_interval(mins => ${STALE_MINUTES})`;
  const [job] = await sql`
    select id, idea, profile, status, stage, progress, script, seo, facts, sources,
           video_url, thumb_url, duration_sec, error, created_at, updated_at
    from jobs where id = ${id}`;
  return (job as Job) ?? null;
}
