/**
 * Brand leader Roadmap builder.
 *
 * Courses + Roadmap are shared org surfaces (available to both COMMUNITY and
 * BRAND orgs). This route reuses the EXACT same client builder the community
 * app renders — it hits /api/community/roadmap/*, now guarded by
 * `requireOrgLeader()` (resolves the caller's own org server-side), so a brand
 * leader can build their roadmap and attach course lessons (LESSON steps) to
 * it, scoped to their own org. Rendered inside the /brand route-group layout.
 */
export { default } from "@/app/community/roadmap/page";
