import { notFound } from "next/navigation";
import {
  PostEditRequestPanelHarness,
  type PostEditRequestCase,
} from "@/e2e/visual/harness-components/PostEditRequestPanelHarness";

/**
 * Visual-verification harness — the planner row's EDITING section
 * (`components/editing/PostEditRequestPanel.tsx`) rendered against fixtures.
 *
 * ⚠️ THIS REPLACED `/review/harness/edit-request-page`, which photographed the
 * standalone /editing board. Owner, 2026-08-08: *"editing shouldnt be it's own
 * page. this should be built into the plan post flow and also the auto poster
 * slideout when I click on a row."* The board is gone; every state it covered
 * is a case here, in the surface the creator now meets it in.
 *
 * `?case=entry|composing|no-reference|assembling|insufficient-credits|lite|delivered|statuses`
 *
 * Gated out of production builds: `next build` / `next start` / every Vercel
 * deploy run with NODE_ENV=production, so this tree only exists under
 * `next dev`. That is the whole security story — no auth check is needed
 * because there is no reachable production URL.
 */
const CASES: PostEditRequestCase[] = [
  "entry",
  "composing",
  "multi-composing",
  "no-reference",
  "assembling",
  "insufficient-credits",
  "lite",
  "delivered",
  "multi-delivered",
  "statuses",
];

export default async function PlannerEditRequestHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = CASES.includes(raw as PostEditRequestCase)
    ? (raw as PostEditRequestCase)
    : "entry";

  return <PostEditRequestPanelHarness kase={kase} />;
}
