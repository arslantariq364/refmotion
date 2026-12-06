import { NextResponse } from "next/server";
import { getJob } from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const job = await getJob(id);
    if (!job) return NextResponse.json({ error: "We couldn't find that video." }, { status: 404 });
    return NextResponse.json(job, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[jobs] read error", err);
    return NextResponse.json({ error: "We couldn't load this video. Please try again in a moment." }, { status: 500 });
  }
}
