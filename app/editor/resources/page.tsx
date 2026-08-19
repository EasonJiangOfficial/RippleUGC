/**
 * Staff Resources library, inside the editor workspace.
 *
 * The SAME component and APIs the org leader uses (components/org/OrgResourcesPage
 * → /api/org/resources*), mounted here so a confined staff seat reaches it
 * without leaving /editor — the middleware confinement bounces every page outside
 * this route group. Server-side scoping to the staffer's own org is
 * requireOrgLeader()'s job. See lib/org/staff-content-access.ts.
 */
export { default } from "@/components/org/OrgResourcesPage";
