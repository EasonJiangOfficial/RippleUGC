/**
 * The editor onboarding brief — the short read a newly approved editor gets
 * before their first job.
 *
 * ⛔ THERE IS NO PAYOUT STEP AND NO TAX STEP IN *THIS* LIST, DELIBERATELY —
 * but not because they do not exist. They DO: they are steps 2 and 3 of the
 * roadmap rendered under this brief on the same page
 * (`EditorPayoutDestinationCard` and `EditorTaxFormCard`, built by
 * `buildEditorOnboardingRoadmap`). The reason once written here — "Ripple has
 * no payout account, no tax form and no earnings model on this branch" — went
 * stale when the editor payout lane shipped. The real reason is the split
 * app/editor/onboarding/page.tsx documents: this file is read-and-confirm
 * MATERIAL, the roadmap is the live PREDICATE. A form belongs in the second.
 *
 * ⛔ NOTHING HERE IS A PUBLISH GATE. Finishing onboarding unlocks the /editor
 * workspace for a NEW self-serve editor and nothing else. It never holds a
 * creator's post — `lib/posts/editor-hold.ts` is the only authority on that.
 *
 * Pure data, imported by BOTH the page (client) and GET /api/editor/onboarding
 * (server), so the screen and the API can never describe different steps.
 */
import type { MessageKey } from "@/lib/i18n/catalogue";

export interface EditorOnboardingStep {
  id: string;
  /**
   * ⚠️ THE ENGLISH FALLBACK, NOT NECESSARILY WHAT THE SCREEN RENDERS. The page
   * looks the card up by `id` in `EDITOR_ONBOARDING_STEP_KEYS` below and reads
   * it through `useEditorT`, which resolves to exactly these words in English.
   * The API (GET /api/editor/onboarding) is a SERVER route with no reader
   * locale and keeps sending these, which is correct: it describes the list,
   * it is not the screen.
   */
  title: string;
  body: string;
}

export const EDITOR_ONBOARDING_STEPS: readonly EditorOnboardingStep[] = [
  {
    id: "how-work-arrives",
    title: "How work reaches you",
    // ⚠️ THIS USED TO SAY "you never go looking for work, and you never pick a
    // creator yourself" — while row 3 of the editor's own sidebar
    // (app/editor/layout.tsx `EDITOR_NAV`) is /editor/marketplace, an open pool
    // with a Claim control, and finishing this very page is part of what opens
    // it. Both routes are real, so both are described.
    body:
      "Work reaches you two ways. A head editor can assign you a creator: their posts land in your queue when the creator hands their clips over, and you do nothing to get them. Or you open Marketplace in the sidebar and claim an open job yourself. Claiming opens up once you finish this page and the setup steps below it.",
  },
  {
    id: "the-round-trip",
    title: "The round trip",
    body:
      "Open a post, press Start, and it moves to In progress. When your cut is uploaded, press Finish. That sends the post back to the creator for feedback. Until you press Finish, the post is held and nothing publishes.",
  },
  {
    id: "revisions",
    title: "Revisions come back to you",
    body:
      "A creator can ask for a revision. The post returns to your queue in the same place it was, with their notes attached. Read the notes before you re-open the timeline.",
  },
  {
    id: "the-bar",
    title: "The bar",
    body:
      "Match the creator's existing style, keep the hook in the first two seconds, and deliver inside the window you told us about in your application. If something blocks you, say so on the post rather than going quiet.",
  },
] as const;

/**
 * Step id to its pair of catalogue keys. Separate from the data above so this
 * file stays importable by the server route with no i18n dependency, and so a
 * step added without a key still renders its English words rather than nothing.
 */
export const EDITOR_ONBOARDING_STEP_KEYS: Readonly<
  Record<string, { title: MessageKey<"workspace">; body: MessageKey<"workspace"> }>
> = {
  "how-work-arrives": {
    title: "onboarding.step.howWorkArrives.title",
    body: "onboarding.step.howWorkArrives.body",
  },
  "the-round-trip": {
    title: "onboarding.step.theRoundTrip.title",
    body: "onboarding.step.theRoundTrip.body",
  },
  revisions: {
    title: "onboarding.step.revisions.title",
    body: "onboarding.step.revisions.body",
  },
  "the-bar": {
    title: "onboarding.step.theBar.title",
    body: "onboarding.step.theBar.body",
  },
};
