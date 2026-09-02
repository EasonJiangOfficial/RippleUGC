/**
 * `/editing` — everything this creator has sent to their editor.
 *
 * Ported from V2's editing board for its UX, its states and its copy voice.
 * NOT ported: V2's `EditRequest` model family, which shipped a second editing
 * data model alongside the post-based flow and was removed for exactly that
 * reason. Every block on this page is a `ScheduledPost` — the same row the
 * planner shows — so the queue and the planner cannot drift apart.
 *
 * ACCESS IS DECIDED HERE, server-side, before a byte of the page is sent. Read
 * `require-editing-access.ts` for the rule and for why a hidden nav row is not
 * enough on its own.
 */
import type { Metadata } from "next";
import { requireEditingAccess } from "@/app/editing/require-editing-access";
import { redirectIfLiteEditingLocked } from "@/lib/editor/require-lite-editing";
import { EditingQueueView } from "@/components/creator-editing/EditingQueueView";
import {
  EditorDirection,
  EditorLocaleProvider,
} from "@/lib/i18n/useEditorLocale";

export const metadata: Metadata = {
  title: "Editing",
  robots: { index: false, follow: false },
};

export default async function EditingPage() {
  // TWO gates, and they answer different questions. MERGE REPAIR (v2/catchup):
  // the plan gate was lost when this page was rebuilt on ScheduledPost, so a
  // Lite/FREE creator with an assigned editor reached the surface their plan
  // does not include.
  //
  //   1. PLAN — `redirectIfLiteEditingLocked` (the SAME guard /auto-edit runs):
  //      PRO/MAX, or a live boosted campaign, unlock editing. Lite/FREE go to
  //      billing. It has to run FIRST: "your plan does not include this" is a
  //      different, more useful answer than being bounced to the planner.
  //   2. RELATIONSHIP — `requireEditingAccess`: an assigned editor, or a job
  //      already in flight, and the creator's own auto-editing switch.
  await redirectIfLiteEditingLocked();
  await requireEditingAccess();
  /**
   * ═══ THE LANGUAGE SELECTOR LIVES HERE NOW ══════════════════════════════
   * Owner, 2026-09-01: *"I wante the language selector more on the editing
   * page not on the main landing page"*, then *"move it over"*. It was in the
   * landing nav for one day (2026-08-31 to 2026-09-01) and is gone from there;
   * `app/page.tsx` carries the tombstone.
   *
   * WHY THIS PAGE IS THE RIGHT HOME. The five locales (en/hi/tl/ur/id) were
   * written for the people who cut the videos, and this is the hand-off
   * surface where that work is described. A visitor reading the marketing page
   * is not that audience.
   *
   * ⚠️ `persist={false}`, AND IT IS NOT A PREFERENCE. `/api/editor/locale` is
   * behind `requireEditor()` and behind middleware's `/api/editor*` gate. The
   * reader of THIS page is a CREATOR, who by definition holds no editor seat,
   * so a GET would 403 and a PATCH would 403-then-ROLL-BACK — a selector that
   * visibly snaps back to English the moment anyone uses it. With the flag off
   * `localStorage["ripple.editor.locale"]` IS the store, which is the SAME key
   * the landing page, `/become-editor` and the editor workspace all read. So
   * it is still ONE language per person, not a second one for this page.
   *
   * ⛔ DO NOT "FIX" THIS BY OPENING `/api/editor/locale` TO CREATORS. That
   * endpoint is self-scoped to an editor seat on purpose. A creator-side
   * language that must survive a new device needs its own column and its own
   * route, and nobody has asked for that.
   *
   * `EditorDirection` is what makes an Urdu reader's page read right to left.
   * It is the ONE direction mechanism; do not add a second.
   */
  return (
    <EditorLocaleProvider persist={false}>
      <EditorDirection>
        <EditingQueueView />
      </EditorDirection>
    </EditorLocaleProvider>
  );
}
