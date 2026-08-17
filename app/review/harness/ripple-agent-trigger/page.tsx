import { notFound } from "next/navigation";
import { HelpWidget } from "@/components/help/HelpWidget";

/**
 * Visual-verification harness — the Ripple agent TRIGGER, closed. Renders the
 * REAL widget so the mark, the circle and both themes can be judged as
 * shipped. Clicking it opens the real agent (the plan fetch fails here and
 * falls back to the help tier, which is the documented fail-closed default).
 * Gated out of production builds.
 */
export default function RippleAgentTriggerHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <main className="min-h-screen bg-[var(--background)] p-10">
      <h1 className="text-2xl font-semibold text-themed">
        Ripple agent trigger
      </h1>
      <p className="mt-2 text-sm text-themed-muted">
        The trigger is pinned to the bottom right of the viewport.
      </p>
      <HelpWidget />
    </main>
  );
}
