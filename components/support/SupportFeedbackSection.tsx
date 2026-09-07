"use client";

/**
 * The feedback / bug-report block on `/support`.
 *
 * ═══ WHY THIS EXISTS AT ALL ════════════════════════════════════════════════
 * `components/help/FeedbackForm.tsx` was mounted in exactly ONE place — the
 * floating "?" `HelpWidget`. That widget is being replaced by a full-screen
 * agent, and when it goes, feedback and bug reporting lose their only door in
 * the entire product. No error, no failing test, no grep hit: the entry point
 * simply stops existing. The owner's decision is that `/support` is the new
 * home, so this is a MOVE of an existing capability, not a new feature.
 *
 * ═══ WHY A CLIENT WRAPPER AND NOT THE FORM DIRECTLY ════════════════════════
 * `/support` is a server component (it resolves the viewer's Discord channel in
 * one query). `FeedbackForm` requires an `onSwitchToHelp` callback, and a
 * function cannot cross the server/client boundary. So this file is the
 * boundary — and nothing else. It adds NO second copy of the form, no forked
 * submit logic, no duplicated states. Two feedback forms that drift apart is a
 * worse problem than the one being fixed.
 *
 * ═══ WHAT "ASK FOR HELP" MAPS TO ═══════════════════════════════════════════
 * The form's own type selector (Bug / Feature Request / Usability / Other) is
 * reused as-is; it is also the shape of `FeedbackCategory` in the schema and of
 * the Zod enum on `POST /api/help/feedback`, so there is no QUESTION category
 * to add without a migration. That is the right answer anyway: `Feedback` is a
 * write-only table an admin reads later, so a question posted into it gets no
 * reply. A question needs a human, and on this page a human means Discord.
 * Hence `onSwitchToHelp` (the "Ask a question" button on the form's own success
 * screen) sends the creator to the SAME Discord destination the card at the top
 * of the page resolved, rather than to the widget's chat tab that is going
 * away.
 */

import { FeedbackForm } from "@/components/help/FeedbackForm";
import type { SupportAction } from "@/lib/discord/support-link";

export function SupportFeedbackSection({ ask }: { ask: SupportAction }) {
  // `external` links leave for discord.com; the not-linked case is an internal
  // OAuth start route that answers with a 302, so it must be a same-tab
  // navigation rather than a popup.
  const goAsk = () => {
    if (ask.external) window.open(ask.href, "_blank", "noopener,noreferrer");
    else window.location.assign(ask.href);
  };

  return (
    <section id="report" aria-labelledby="support-feedback-heading" className="scroll-mt-8">
      <h2 id="support-feedback-heading" className="text-micro uppercase text-themed-dim">
        Report a bug or send feedback
      </h2>
      {/* Deliberately does NOT restate what the form's own intro line already
          says ("Report bugs, request features, or share any feedback"). This
          paragraph only carries what the form cannot know: that the page is
          recorded, and where a QUESTION goes instead. */}
      <p className="mt-3 max-w-xl text-body text-themed-muted">
        Pick the type, tell us what happened, and attach a screenshot if you have one. We
        record the page you were on. If you want a conversation,{" "}
        <button
          type="button"
          onClick={goAsk}
          data-testid="support-feedback-ask"
          className="font-medium text-[var(--link)] hover:underline"
        >
          ask in Discord
        </button>{" "}
        instead. That is where we reply.
      </p>
      <div
        data-testid="support-feedback-form"
        className="mt-4 border border-[var(--hairline)] bg-[var(--surface-secondary)]"
      >
        <FeedbackForm onSwitchToHelp={goAsk} />
      </div>
    </section>
  );
}
