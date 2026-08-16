import type { Metadata } from "next";
import { EditorsClient } from "./EditorsClient";

/**
 * /editors — the public front door for video editors.
 *
 * WHY THIS PATH:
 *   - It cannot live under /editor: middleware.ts confines that whole surface
 *     to accounts that already hold an editor seat, which no prospect does
 *     (the same reasoning /become-editor documents for itself).
 *   - The plural is the outward-facing form, same as /creators/[slug] next to
 *     the app's inward surfaces: /editor is the workspace, /editors is the
 *     pitch. Middleware's editor gate matches only "/editor" exactly or
 *     "/editor/", so "/editors" is untouched by it.
 *   - Classified public + shell-less in lib/route-classification.ts (the
 *     /become-editor / /enable-creator pattern) so AppLayout never bounces
 *     the logged-out visitors the page exists for.
 *
 * The pitch leads to /become-editor (the application step), which handles the
 * signed-out redirect through /register with a callbackUrl back to itself.
 */
export const metadata: Metadata = {
  title: "Edit for Ripple | Ripple",
  description:
    "Claim short-form editing jobs from a live queue. Earn 3.5 credits per delivered edit, one credit is one US dollar. Withdrawals are requested in-app and paid by hand.",
};

export default function EditorsPage() {
  return <EditorsClient />;
}
