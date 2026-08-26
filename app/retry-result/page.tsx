import type { Metadata } from "next";
import {
  parseRetryResultStatus,
  type RetryResultStatus,
} from "@/lib/posts/retry-result-status";

/**
 * Public outcome page for the one-click email "Retry" link. Reached AFTER the
 * /api/posts/[id]/retry-link endpoint runs the retry and 303-redirects here
 * with a `status` query param. Self-contained, light theme, no app shell — it
 * renders for a logged-OUT visitor.
 *
 * It lives at /retry-result (NOT under /posts) on purpose: /posts is a creator
 * route prefix guarded by middleware (redirects anonymous users to /login),
 * and the AppLayout client classifier would also push /login. /retry-result is
 * added to the public allowlist in lib/route-classification.ts so it renders
 * shell-less for anyone.
 */

export const metadata: Metadata = {
  title: "Retry result · RippleUGC",
  robots: { index: false, follow: false },
};

interface Outcome {
  emoji: string;
  heading: string;
  body: string;
  /** Accent color for the heading/icon. */
  accent: string;
}

function outcomeFor(status: RetryResultStatus): Outcome {
  switch (status) {
    case "success":
      return {
        emoji: "✓",
        heading: "Re-posted",
        body: "We re-published your post. You can close this tab. It's live now.",
        accent: "#059669",
      };
    case "already":
      return {
        emoji: "✓",
        heading: "Already published",
        body: "This post is already live: no retry was needed. You're all set.",
        accent: "#059669",
      };
    case "processing":
      return {
        emoji: "⏳",
        heading: "Still publishing",
        body: "Your previous attempt is still being processed. No retry is needed. It should finish shortly.",
        accent: "#2563eb",
      };
    case "cap":
      return {
        emoji: "⏱",
        heading: "TikTok daily cap reached",
        // ⚠️ NOT "resets within 24h" — that names a wrong mechanism (see
        // lib/posts/cap-retry.ts's docblock). This is TikTok's cap on how many
        // distinct creators may post through Ripple's single API client in a
        // 24h window, shared across every Ripple creator, lifted only by an
        // audit — not by waiting out a fixed clock. Ripple auto-retries this
        // post on its own schedule; nothing for the visitor to do or time.
        body: "TikTok limits how many creators can post through Ripple's app in a 24-hour window — this is shared across every Ripple creator, not a limit on this account. Ripple is retrying it automatically. No action needed here.",
        accent: "#d97706",
      };
    case "invalid":
      return {
        emoji: "⚠",
        heading: "This link can't be used",
        body: "This retry link is invalid or has expired (links last 7 days). Open RippleUGC and retry the post from there.",
        accent: "#d97706",
      };
    case "failed":
    default:
      return {
        emoji: "✕",
        heading: "Couldn't retry",
        body: "We couldn't re-post this right now. Open RippleUGC to see the details and try again.",
        accent: "#dc2626",
      };
  }
}

export default async function RetryResultPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const outcome = outcomeFor(parseRetryResultStatus(status));

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        background: "#f7f7f8",
        fontFamily:
          "'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
      }}
    >
      <div
        style={{
          maxWidth: 440,
          width: "100%",
          background: "#ffffff",
          border: "1px solid #e4e4e7",
          borderRadius: "var(--radius-card)",
          padding: "40px 32px",
          textAlign: "center",
        }}
      >
        <div
          aria-hidden
          style={{
            fontSize: 40,
            lineHeight: 1,
            color: outcome.accent,
            marginBottom: 16,
          }}
        >
          {outcome.emoji}
        </div>
        <p
          style={{
            margin: "0 0 6px",
            color: "#2563eb",
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: "1.5px",
            textTransform: "uppercase",
          }}
        >
          RippleUGC
        </p>
        <h1
          style={{
            margin: "0 0 12px",
            fontSize: 24,
            fontWeight: 600,
            color: "#111111",
            lineHeight: 1.25,
          }}
        >
          {outcome.heading}
        </h1>
        <p
          style={{
            margin: "0 0 24px",
            color: "#52525b",
            fontSize: 15,
            lineHeight: 1.55,
          }}
        >
          {outcome.body}
        </p>
        <a
          href="/dashboard"
          style={{
            display: "inline-block",
            padding: "12px 24px",
            background: "#2563eb",
            color: "#ffffff",
            textDecoration: "none",
            borderRadius: "var(--radius-control)",
            fontWeight: 600,
            fontSize: 14,
          }}
        >
          Open RippleUGC
        </a>
      </div>
    </main>
  );
}
