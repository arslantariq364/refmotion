// Starts the render workflow on GitHub Actions (see cloud/CONTRACT.md, step 1).

export class DispatchError extends Error {}

export async function dispatchRender(jobId: string): Promise<void> {
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  const repo = process.env.GITHUB_REPO || "arslantariq364/refmotion";
  if (!token) throw new DispatchError("the renderer isn't connected yet (GITHUB_DISPATCH_TOKEN is missing)");

  let res: Response;
  try {
    res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/render.yml/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "WildCut/1.0",
      },
      body: JSON.stringify({ ref: "main", inputs: { job_id: jobId } }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    throw new DispatchError("the renderer couldn't be reached");
  }
  if (res.ok) return;

  const hint =
    res.status === 401 || res.status === 403
      ? "the renderer rejected our access token"
      : res.status === 404
        ? "the render workflow wasn't found"
        : `the renderer answered with an error (${res.status})`;
  throw new DispatchError(hint);
}
