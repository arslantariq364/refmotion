import type { Metadata } from "next";
import { JobView } from "@/components/JobView";
import { getJob } from "@/lib/jobs";
import type { Job } from "@/lib/types";

export const metadata: Metadata = { title: "Your video", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Render the first state on the server so the page never opens on a blank skeleton.
  let initial: Job | null = null;
  let missing = false;
  try {
    initial = await getJob(id);
    missing = initial === null;
  } catch {
    /* the client will retry and show its own error state */
  }
  // dates arrive as Date objects from the driver; the client expects ISO strings
  return <JobView id={id} initial={initial ? JSON.parse(JSON.stringify(initial)) : null} initialMissing={missing} />;
}
