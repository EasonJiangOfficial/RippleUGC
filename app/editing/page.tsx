import { redirect } from "next/navigation";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";

/**
 * `/editing` — A REDIRECT, AND DELIBERATELY NOT A DELETION.
 *
 * ═══ WHAT THIS PAGE USED TO BE ═════════════════════════════════════════════
 * The standalone creator edit-request board (owner spec Q12.5), whose docblock
 * carried the owner's ruling verbatim:
 *
 *   > "Make this a separate page where creators have to drag in their videos
 *   > like ingredients and then make a request per video with the reference
 *   > video attachment. It should not be a part of the post planner."
 *
 * ═══ WHY IT IS NOT THAT ANY MORE ═══════════════════════════════════════════
 * Owner, 2026-08-08, reversing the above: *"editing shouldnt be it's own page.
 * this should be built into the plan post flow and also the auto poster
 * slideout when I click on a row."* Both halves shipped — the composer's Plan
 * path raises the request (components/posts/composer/ComposerAssetsStep.tsx),
 * and the row slideout shows its state, its delivery and the way to put the
 * finished cut on the post (components/editing/PostEditRequestPanel.tsx). The
 * board component is gone; nothing here renders a second copy of those states.
 *
 * ═══ WHY A REDIRECT AND NOT A 404 ══════════════════════════════════════════
 * Three creator notifications pointed at `/editing` for months
 * (EDIT_REQUEST_DELIVERED, EDIT_REQUEST_RETURNED_TO_POOL,
 * EDIT_REQUEST_CANCELLED, in lib/editor/notifications.ts). Those rows exist in
 * the database and cannot be edited retroactively in anyone's inbox, and a
 * Stripe Checkout session created before this deploy still carries
 * `success_url = /editing?topup=success` (app/api/credits/topup/route.ts).
 * Deleting the route would turn every one of them into a 404 — strictly worse
 * than the page staying. New notifications deep-link to the planner row itself
 * (`creatorEditRequestLink`); this catches the old ones.
 *
 * Permanent (308 via `redirect`'s default in an App Router page) is wrong here
 * and is not what this does: `redirect()` issues a 307, so if the destination
 * ever changes again a cached permanent redirect is not baked into browsers.
 *
 * ⚠️ ?tab=planner IS LOAD-BEARING. `/posts/create` opens on the "new" tab
 * (app/posts/create/page.tsx); the requests these links are about are PLANNER
 * ROWS, so the tab that shows rows is the honest destination.
 */
export default async function EditingRedirectPage() {
  await redirectIfLiteEditingLocked();
  redirect("/posts/create?tab=planner");
}
