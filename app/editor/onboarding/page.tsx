import { EditorOnboardingView } from "@/components/editor/EditorOnboardingView";

/**
 * /editor/onboarding — where every editor lands until Discord + PayPal + the
 * signed tax form are done. See `app/editor/layout.tsx` for the lock (a
 * not-yet-onboarded editor is redirected here from every other /editor/*
 * page) and `lib/editor/requests.ts`'s `claimEditRequest` for the SERVER-SIDE
 * half — the layout redirect is a courtesy, not the gate.
 *
 * This route is EXEMPT from its own lock (see `ONBOARDING_LOCK_EXEMPT_PATHS`
 * in the layout) — otherwise an incomplete editor could never reach the page
 * that lets them finish.
 */
export default function EditorOnboardingPage() {
  return <EditorOnboardingView />;
}
