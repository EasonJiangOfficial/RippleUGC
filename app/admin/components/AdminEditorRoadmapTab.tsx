/**
 * Admin → Editor Roadmap. The owner's authoring surface for the Ripple
 * editor onboarding roadmap (owner, verbatim: *"For the roadmap allow me to
 * change the editor roadmap and admin. They should be the same thing, with
 * the same functionality as the brand or community roadmap."*).
 *
 * A RE-EXPORT of the existing roadmap builder, exactly like `app/brand/roadmap`
 * is (and exactly like `AdminEditorCourseTab` re-exports the course builder
 * beside it) — that is the established pattern for a second consumer of this
 * surface, and it means the admin gets every behaviour the builder already
 * has for free: reorder (drag), mark steps required, attach lessons and org
 * resources, add/edit/delete steps, publish.
 *
 * It needs no admin-specific API. The builder calls `/api/community/roadmap/*`,
 * which resolve the acting org through `requireOrgLeader()` — and that guard
 * already resolves THE PLATFORM ORG for a platform admin (extended for the
 * editor course, 2026-08-14), so the very same handlers read and write
 * Ripple's own roadmap and nothing else. See lib/community/auth.ts.
 */
export { default } from "@/app/community/roadmap/page";
