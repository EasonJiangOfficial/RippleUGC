/**
 * Admin → Editor Resources. The owner's library for the Ripple editor
 * course/roadmap's attachable resources (images/PDFs/videos/links).
 *
 * A RE-EXPORT of the existing org-resources page, exactly like
 * `AdminEditorCourseTab` / `AdminEditorRoadmapTab` re-export their builders.
 * NOT a navigation to `/community/resources`: two external reviews found
 * that surface unreachable for an admin with no org (its layout guard
 * refuses anyone without real community access or an active impersonation,
 * before any API call runs) and its scope signal did not survive a second
 * in-page action once the admin did get there. Staying on `/admin` sidesteps
 * both — `requireOrgLeader()` reads ADMIN_PLATFORM_SCOPE_HEADER, which
 * `OrgResourcesPage`'s fetches attach whenever `window.location.pathname`
 * starts with `/admin` (lib/community/admin-platform-scope.ts), and that
 * never changes for as long as this tab is mounted: folder navigation inside
 * `OrgResourcesPage` is local React state, not a route change.
 */
export { default } from "@/components/org/OrgResourcesPage";
