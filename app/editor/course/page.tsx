import { Suspense } from "react";
import { notFound } from "next/navigation";
import { MemberCourseView } from "@/components/community/MemberCourseView";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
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
export default async function EditorCoursePage() {
  // `requireEditor` (not the raw session) so an admin "Log in as <editor>"
  // resolves the editor, exactly like every other /editor API.
  const editor = await requireEditor();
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
      fallback={
        <div className="flex justify-center py-16">
          <RippleLoader label="Loading course" size={28} />
        </div>
      }
    >
      <MemberCourseView communityId={orgId} />
    </Suspense>
  );
}
