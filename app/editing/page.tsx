/**
 * `/editing` - everything this creator has sent to an editor.
 *
 * Ported from V2's `/auto-edit`. The route is `/editing` here because main has
 * no `/editing` redirect to protect: V2 could not reuse the path (a 307 there
 * carried three notification deep links and an old Stripe `success_url`), and
 * none of that exists on main. "Auto editing" is the owner's name for the
 * HUMAN editing loop, so the plain word is the honest one.
 *
 * The page is a view, not a store. Every block is one `EditRequest` row read
 * once through `GET /api/editing/requests`, and both tabs render that same
 * array - so the queue and the deliveries library cannot drift apart.
 *
 * ACCESS IS DECIDED IN `layout.tsx`, server-side, before this renders.
 */
import { EditingPageView } from "@/components/editing/EditingPageView";

export default function EditingPage() {
  return <EditingPageView />;
}
