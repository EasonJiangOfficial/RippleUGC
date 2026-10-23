/**
 * Staff Resources library, inside the editor workspace.
 *
 * The SAME component and APIs the org leader uses (components/org/OrgResourcesPage
 * → /api/org/resources*), mounted here so a confined staff seat reaches it
 * without leaving /editor — the middleware confinement bounces every page outside
 * this route group. Server-side scoping to the staffer's own org is
 * requireOrgLeader()'s job. See lib/org/staff-content-access.ts.
 *
 * READ-ONLY. Owner, 2026-08-26: *"for editor resources they should be set by an
 * admin, the editor themselves shouldn't be able to set resources"* … *"only
 * view them and download stuff"*. `readOnly` removes the authoring controls;
 * the authorization is app/api/org/resources/write-guard.ts, which refuses a
 * STAFF seat on every write verb regardless of what the client renders.
 */
import OrgResourcesPage from "@/components/org/OrgResourcesPage";

export default function EditorResourcesPage() {
  return <OrgResourcesPage readOnly />;
}
