import { notFound } from "next/navigation";
import { MemberRoadmapView } from "@/components/community/MemberRoadmapView";
import { requireEditor } from "@/lib/editor/auth";
import {
  approvedEditorSince,
  platformCourseOrgId,
} from "@/lib/editor/course-access";

/**
 * /editor/roadmap — Ripple's own onboarding/training roadmap for editors.
 *
 * Owner, verbatim: "For the roadmap allow me to change the editor roadmap and
 * admin. They should be the same thing, with the same functionality as the
 * brand or community roadmap. Allow me to rearrange stuff, make stuff
 * required, add resources and stuff, but this is for ripple editors
 * obviously."
 *
 * SO NOTHING HERE IS NEW, exactly like `/editor/course` beside it. This is
 * the community member's learner surface (`MemberRoadmapView`) pointed at THE
 * PLATFORM ORG's roadmap — the same weeks/steps checklist, the same
 * required-step gating, the same linked-lesson gate, the same attached
 * resources. Progress is ordinary `RoadmapStepProgress`, keyed on the
 * editor's own user id. See lib/editor/course-access.ts for the scoping
 * argument (the exported names say "course" — they are generic org-id/editor
 * checks reused as-is here rather than duplicated under a new name).
 *
 * `lessonPath` is passed because Roadmap and Course are SEPARATE routes here
 * (unlike the community dashboard, where they are tabs on one page) — see the
 * prop's doc comment on `MemberRoadmapView` for why that had to be lifted out
 * instead of forking a second view component.
 *
 * ⛔ IT IS A STRING, AND IT HAS TO BE. This is a SERVER component and
 * `MemberRoadmapView` is `"use client"`. Until this fix the prop was a
 * function literal (an inline arrow built onto the old `lessonHref` prop) —
 * which React cannot serialise across that boundary, so EVERY editor who
 * opened this page got the global error boundary ("Something went wrong")
 * instead of the roadmap, with "Functions cannot be passed directly to Client
 * Components" in the log (QA editing-assignment-06). The page is unlinked
 * since the 2026-08-27 nav cut but still served and reachable by URL, which is
 * why it broke silently for so long.
 *
 * ACCESS. Three layers, and the innermost one is the real gate:
 *   1. `app/editor/layout.tsx` — the /editor route-group seat guard;
 *   2. this page — an approved, active `EditorProfile` (a pending applicant or
 *      a revoked editor gets a 404, not a broken shell);
 *   3. the APIs themselves — `requireCommunityMember(..., allowPlatformEditor)`
 *      re-checks the same thing on every read and check-off, so the page is a
 *      convenience and never the boundary.
 */
// Reaches Postgres per request (`requireEditor` -> editor session and
// course access); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export default async function EditorRoadmapPage() {
  // `requireEditor` (not the raw session) so an admin "Log in as <editor>"
  // resolves the editor, exactly like every other /editor API.
  const editor = await requireEditor();
  if (editor.error || !editor.userId) notFound();

  const [orgId, approvedAt] = await Promise.all([
    platformCourseOrgId(),
    approvedEditorSince(editor.userId),
  ]);
  // No platform org yet ⇒ no editor roadmap can exist. Pending/revoked editor
  // ⇒ not their surface. Both are a 404 rather than a message, because
  // neither should confirm that a Ripple roadmap exists.
  if (!orgId || !approvedAt) notFound();

  // No Suspense boundary needed here (unlike /editor/course): MemberRoadmapView
  // uses usePathname/useRouter, not useSearchParams, and renders its own
  // RippleLoader while its client-side fetch is in flight.
  return (
    <MemberRoadmapView communityId={orgId} lessonPath="/editor/course" />
  );
}
