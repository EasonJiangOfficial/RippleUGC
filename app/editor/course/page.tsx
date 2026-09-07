import { Suspense } from "react";
import { notFound } from "next/navigation";
import { MemberCourseView } from "@/components/community/MemberCourseView";
import { CourseLoading } from "./CourseLoading";
import { requireEditor } from "@/lib/editor/auth";
import {
  approvedEditorSince,
  platformCourseOrgId,
} from "@/lib/editor/course-access";

/**
 * /editor/course — Ripple's own training course for new editors.
 *
 * Owner, 2026-08-14: *"add a course page where I can upload vids to teach new
 * ripple editors how to edit ugc videos, just use the same course feature that
 * exists for brands communities and creators"*.
 *
 * SO NOTHING HERE IS NEW. This is the community member's learner surface
 * (`MemberCourseView`) pointed at THE PLATFORM ORG's course tree — the same
 * modules/lessons list, the same multi-format lesson pane (video + PDF + text
 * together), the same signed playback, the same playhead pings, and the same
 * explicit Finish gated on reaching the end of the video. Progress is ordinary
 * `LessonProgress`, keyed on the editor's own user id, so an editor's progress
 * is their own. See lib/editor/course-access.ts for the scoping argument.
 *
 * ACCESS. Three layers, and the innermost one is the real gate:
 *   1. `app/editor/layout.tsx` — the /editor route-group seat guard;
 *   2. this page — an approved, active `EditorProfile` (a pending applicant or
 *      a revoked editor gets a 404, not a broken shell);
 *   3. the APIs themselves — `requireCommunityMember(..., allowPlatformEditor)`
 *      re-checks the same thing on every read, play, ping, and finish, so the
 *      page is a convenience and never the boundary.
 *
 * ⚠️ NO NAV ENTRY. The editor sidebar is owned elsewhere; this route works when
 * navigated to directly and still needs a link adding to EDITOR_NAV.
 */
// Reaches Postgres per request (`requireEditor` -> editor session and
// course access); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export default async function EditorCoursePage() {
  // `requireEditor` (not the raw session) so an admin "Log in as <editor>"
  // resolves the editor, exactly like every other /editor API.
  //
  // ⚠️ `allowIncompleteOnboarding` — editing-assignment-07, AND IT IS THE
  // LAYOUT THAT DECIDES THIS, NOT THIS PAGE. `/editor/course` is in
  // `ONBOARDING_LOCK_EXEMPT_PATHS` (app/editor/layout.tsx) precisely so a NEW
  // editor can reach the training BEFORE they acknowledge onboarding — that is
  // the whole point of a course for new editors. Without this option
  // `requireEditor` applied the onboarding gate anyway, answered 403, and this
  // handler turned it into `notFound()`: an approved editor who had done all
  // three steps but not pressed confirm got Next's 404 on the one page the
  // layout had gone out of its way to let them open.
  //
  // ⛔ IT WEAKENS NOTHING ELSE. The two gates below are untouched and are the
  // real boundary: a PENDING applicant or a REVOKED editor has no
  // `approvedEditorSince`, so they still get the 404. And the course APIs
  // re-check membership on every read, play, ping and finish
  // (`requireCommunityMember(..., allowPlatformEditor)`), so this page was
  // never the authorization anyway — see the docblock above.
  const editor = await requireEditor({ allowIncompleteOnboarding: true });
  if (editor.error || !editor.userId) notFound();

  const [orgId, approvedAt] = await Promise.all([
    platformCourseOrgId(),
    approvedEditorSince(editor.userId),
  ]);
  // No platform org yet ⇒ no editor course can exist. Pending/revoked editor ⇒
  // not their surface. Both are a 404 rather than a message, because neither
  // should confirm that a Ripple training course exists.
  if (!orgId || !approvedAt) notFound();

  return (
    // MemberCourseView reads `useSearchParams()` for its `?lesson=` deep link,
    // which needs a Suspense boundary under an RSC parent.
    <Suspense
      fallback={<CourseLoading />}
    >
      <MemberCourseView communityId={orgId} />
    </Suspense>
  );
}
