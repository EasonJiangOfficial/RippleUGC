/**
 * Admin → Editor Course. The owner's authoring surface for the Ripple
 * editor-training course (owner, 2026-08-14: *"I should be able to change and
 * update vids in admin panel"*).
 *
 * A RE-EXPORT of the existing course builder, exactly like `app/brand/course`
 * is — that is the established pattern for a second consumer of this surface,
 * and it means the admin gets every behaviour the builder already has for free:
 * create/rename/publish/delete a course, add/edit/delete modules and lessons,
 * drag-reorder both, the multi-format lesson slots (video + PDF + text
 * together), and the multipart video upload with real progress, cancel, and
 * replace.
 *
 * It needs no admin-specific API. The builder calls `/api/community/courses/*`,
 * which resolve the acting org through `requireOrgLeader()` — and that guard
 * now resolves THE PLATFORM ORG for a platform admin, so the very same handlers
 * read and write Ripple's own course and nothing else. See lib/community/auth.ts.
 */
export { default } from "@/app/community/course/page";
