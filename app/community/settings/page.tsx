import { redirect } from "next/navigation";

/**
 * Legacy route — community settings were merged into the ONE canonical settings
 * page (feature #71). This server component redirects every request to /settings,
 * where the community facet group renders for a community leader. The nav no
 * longer links here; this stub only catches old bookmarks and deep links.
 *
 * Server-side redirect (Next `redirect()` → 307) so it fires during SSR before
 * any client layout hydrates — and AFTER the middleware editor/VA gates, so
 * flagged staff are still bounced to /va|/editor exactly as before (they never
 * reach this stub).
 */
export default function CommunitySettingsRedirect() {
  redirect("/settings");
}
