import { notFound } from "next/navigation";
import {
  PlannerSlideoutSendClips,
  type SendClipsCaseId,
} from "@/e2e/visual/harness-components/PlannerSlideoutSendClips";

/**
 * Visual-verification harness — "upload clips to your editor" in the REAL post
 * planner slide-out, for Pro and Max, single post AND blank draft.
 *
 * Renders the REAL `PlannerSlideout` against a stubbed `fetch` — nothing here
 * queries a database. Gated out of production builds, so this route only
 * exists under `next dev`.
 *
 *   ?case=pro-existing | max-existing | blank-draft | locked
 *   &provider=0        renders OUTSIDE SendClipsAccessProvider
 */
const CASES: ReadonlySet<string> = new Set([
  "pro-existing",
  "max-existing",
  "blank-draft",
  "locked",
]);

export default async function PlannerSendClipsHarnessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  const raw = Array.isArray(params.case) ? params.case[0] : params.case;
  const caseId = (
    CASES.has(raw ?? "") ? raw : "pro-existing"
  ) as SendClipsCaseId;
  const provider =
    (Array.isArray(params.provider) ? params.provider[0] : params.provider) !==
    "0";
  return <PlannerSlideoutSendClips caseId={caseId} withProvider={provider} />;
}
