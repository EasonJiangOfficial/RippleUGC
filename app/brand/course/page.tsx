/**
 * Brand leader Course builder.
 *
 * Courses + Roadmap are shared org surfaces (available to both COMMUNITY and
 * BRAND orgs). This route reuses the EXACT same client builder the community
 * app renders — it hits /api/community/courses/*, which is now guarded by
 * `requireOrgLeader()` and resolves the caller's own org server-side, so a
 * brand leader here only ever touches their own org's courses. Rendered inside
 * the /brand route-group layout (BrandLayout guard + brand chrome).
 */
export { default } from "@/app/community/course/page";
