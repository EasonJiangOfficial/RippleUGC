/**
 * The editor onboarding brief — the short read a newly approved editor gets
 * before their first job.
 *
 * ⛔ THERE IS NO PAYOUT STEP AND NO TAX STEP, DELIBERATELY. Ripple has no
 * payout account, no tax form and no earnings model on this branch, so an
 * onboarding step for any of them would be a form asking for personal data
 * nothing consumes.
 *
 * ⛔ NOTHING HERE IS A PUBLISH GATE. Finishing onboarding unlocks the /editor
 * workspace for a NEW self-serve editor and nothing else. It never holds a
 * creator's post — `lib/posts/editor-hold.ts` is the only authority on that.
 *
 * Pure data, imported by BOTH the page (client) and GET /api/editor/onboarding
 * (server), so the screen and the API can never describe different steps.
 */
export interface EditorOnboardingStep {
  id: string;
  title: string;
  body: string;
}

export const EDITOR_ONBOARDING_STEPS: readonly EditorOnboardingStep[] = [
  {
    id: "how-work-arrives",
    title: "How work reaches you",
    body:
      "A head editor assigns creators to you. Their posts show up in your queue when the creator hands their clips over. You never go looking for work, and you never pick a creator yourself.",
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
