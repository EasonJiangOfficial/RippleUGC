import { notFound } from "next/navigation";
import { PlannerSlideoutAttachVideo } from "@/e2e/visual/harness-components/PlannerSlideoutAttachVideo";

/**
 * Visual-verification harness — the slide-out's ATTACH-video path (2026-08-02).
 *
 * The planner row's "+ Attach video" link was removed at the owner's request;
 * this is where the affordance went. The fixture is the state that would
 * otherwise have been stranded: a SCHEDULED post WITH a publish target and NO
 * video, which renders the existing-post branch where every video control used
 * to be gated on `existingPost.video`.
 *
 * Renders the REAL `PlannerSlideout` against a stubbed `fetch` — nothing here
 * queries a database. Gated out of production builds (`next build` /
 * `next start` / every Vercel deploy run with NODE_ENV=production), so this
 * route only exists under `next dev`.
 */
export default function PlannerAttachVideoHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <PlannerSlideoutAttachVideo />;
}
