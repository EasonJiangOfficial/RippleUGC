import type { Metadata } from "next";
import { EditorsClient } from "./EditorsClient";
import {
  EditorDirection,
  EditorLocaleProvider,
} from "@/lib/i18n/useEditorLocale";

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
    "Claim short-form editing jobs from a live queue. Earn 3.5 credits per delivered edit, one credit is one US dollar, withdraw by PayPal.",
};

export default function EditorsPage() {
  /**
   * ═══ THE LANGUAGE A VISITOR PICKS HERE IS THE ONE /become-editor OPENS IN ══
   * Owner, 2026-09-01: *"for the translation on editors page it should carry
   * over to the become editor route and form"*. `/become-editor` was already
   * translated and already mounted this provider; THIS page had no i18n at
   * all, so there was nothing to carry FROM. Now there is.
   *
   * ⚠️ `persist={false}`, AND IT IS NOT A PREFERENCE. It is the same forced
   * call `/become-editor` and `/editing` document. `/api/editor/locale` is
   * behind `requireEditor()` AND behind middleware's `/api/editor*` gate. The
   * reader of this page is a PROSPECT with no account at all, so a GET would
   * 403 and a PATCH would 403-then-ROLL-BACK: a selector that visibly snaps
   * back to English the first time anybody uses it. With the flag off,
   * `localStorage["ripple.editor.locale"]` IS the store, and that is the SAME
   * key `/become-editor`, `/editing` and the editor workspace all read. The
   * carry-over the owner asked for is that shared key, not a second mechanism.
   *
   * ⛔ DO NOT "FIX" THIS BY OPENING `/api/editor/locale` TO THE PUBLIC. That
   * endpoint is self-scoped to an editor seat on purpose.
   *
   * `EditorDirection` is what makes an Urdu reader's page read right to left.
   * It is the ONE direction mechanism; do not add a second.
   */
  return (
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <EditorsClient />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}
