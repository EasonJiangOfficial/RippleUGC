import { notFound } from "next/navigation";
import { EditingJobsHarness } from "./Harness";

/**
 * Visual-verification harness — THE EDITING JOBS LIST, both viewers.
 *
 * Gated out of production builds, holds no data and makes no query, exactly
 * like every other page under `app/review/harness`. It exists so the creator
 * and the editor views can be screenshotted SIDE BY SIDE in light and dark at
 * 1440 and 390 without seeding two accounts, and so the loading, empty and
 * error states are looked at rather than assumed.
 */
/**
 * `?case=long`  40 jobs with staggered deadlines — the queue the owner is
 *               picturing (2026-08-27: *"more and more jobs it'll just be a
 *               bigg que stacked on top of eachother"*). Default: the nine-row
 *               two-viewer comparison plus the loading/empty/error states.
 * `?case=assets&state=many|none|failed`
 *               THE CREATOR'S MATERIAL panel inside the job slideout, in its
 *               three honest states. The owner judged this one by eye.
 * `?theme=dark` applies `.dark` SERVER-SIDE. A post-load `classList.add("dark")`
 *               is reverted on boot and the "dark" capture comes out light.
 */
export default async function EditingJobsHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  return (
    <EditingJobsHarness
      variant={one(params?.case) ?? "compare"}
      state={one(params?.state)}
      dark={one(params?.theme) === "dark"}
    />
  );
}
