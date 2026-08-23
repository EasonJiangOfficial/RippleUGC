"use client";

/**
 * /review/[token] — the ANONYMOUS public review page.
 *
 * A logged-out surface: no app nav, no sidebar, no dashboard chrome. It is
 * registered as public + shell-less in `lib/route-classification.ts`; without
 * that, AppLayout redirects anonymous visitors to /login and the whole feature
 * is unreachable.
 *
 * The path is /review/* rather than /posts/* deliberately — /posts is a guarded
 * creator prefix in middleware.ts and would bounce the very people this page
 * exists for.
 *
 * THIS FILE IS THE TRANSACTION. It owns the fetch, the two POSTs, and the
 * state machine; `./dossier-review.tsx` owns every pixel. That split is why
 * the visual harness at /review/harness/dossier can render the same component
 * against copied database rows without a screenshot ever being able to approve
 * a real post: the harness passes no `onDecide`.
 *
 * States handled, each visually distinct (a person holding a dead link must be
 * able to tell WHICH kind of dead it is, or they will keep retrying the wrong
 * fix): loading, invalid token, expired, revoked, not-enabled, not-ready,
 * video unavailable, pending (the default actionable state), approved,
 * scheduled-with-no-approval-needed, denied, changes-requested and closed.
 */
import { useCallback, useEffect, useState, use } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DossierNotice, DossierReview } from "./dossier-review";
import type {
  PublicReviewResponse,
  PublicReviewView,
  PublicReviewActionResponse,
} from "@/lib/review-link/types";

type LoadState =
  | { kind: "LOADING" }
  | { kind: "INVALID" }
  | { kind: "EXPIRED" }
  | { kind: "REVOKED" }
  | { kind: "NOT_ENABLED" }
  | { kind: "NOT_READY" }
  | { kind: "READY"; review: PublicReviewView };

/**
 * The four dead-link screens plus not-ready. The COPY is unchanged from the
 * page these replaced — each one still names its own distinct cause, and none
 * of them promises an action the link is not offering.
 */
const NOTICES: Record<
  Exclude<LoadState["kind"], "LOADING" | "READY">,
  { line1: string; line2?: string; body: string }
> = {
  INVALID: {
    line1: "No such",
    line2: "file",
    body: "This review link isn't valid. Double-check the link you were sent, it may have been copied incompletely. If it still doesn't work, ask for a fresh one.",
  },
  EXPIRED: {
    line1: "File",
    line2: "expired",
    body: "Review links stay active for 7 days. Nothing has happened to the video, ask whoever sent it to generate a new link.",
  },
  REVOKED: {
    line1: "File",
    line2: "withdrawn",
    body: "The link was switched off by the team that shared it. If you still need to review this video, ask them for a new link.",
  },
  NOT_ENABLED: {
    line1: "No file",
    line2: "here",
    body: "Link reviews have been switched off for this video. Nothing has happened to it, please review it another way.",
  },
  // No FINISHED cut exists yet, so there is nothing an org reviewer may see.
  // The deliberate omission here is the raw clips: this screen never offers
  // them, never links to them, and never hints at their existence. An org
  // reviews the final video or nothing (owner, 2026-08-19).
  //
  // The copy promises the SAME link keeps working because it genuinely does —
  // the eligibility gate is re-run on every request, so the moment the creator
  // accepts the delivered cut this page renders the video instead.
  NOT_READY: {
    line1: "Not yet",
    line2: "filed",
    body: "This post is still being edited, so there's no finished cut to review. Keep this link. It will show the video as soon as the final version is chosen.",
  },
};

export default function PublicReviewPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);

  const [state, setState] = useState<LoadState>({ kind: "LOADING" });
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/public/review/${encodeURIComponent(token)}`,
        { cache: "no-store" },
      );
      if (res.status === 404) {
        setState({ kind: "INVALID" });
        return;
      }
      const data = (await res.json()) as PublicReviewResponse;
      if (data.state === "OK") {
        setState({ kind: "READY", review: data.review });
      } else {
        setState({ kind: data.state });
      }
    } catch {
      setState({ kind: "INVALID" });
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * POST an action, then re-render from the SERVER's view of the status.
   *
   * The note is OPTIONAL and rides with whichever answer is pressed. It is
   * deliberately NOT a third button hiding a mode switch: making a note an
   * ALTERNATIVE to approving forced a reviewer who liked the video but had one
   * suggestion to either stay silent or reject work they were happy with.
   */
  const act = useCallback(
    async (action: "approve" | "deny", feedback: string) => {
      setSubmitting(true);
      setActionError(null);
      try {
        const res = await fetch(
          `/api/public/review/${encodeURIComponent(token)}/${action}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // The SAME optional field on both endpoints. A blank box sends
            // nothing, which both routes treat as "no note" — so an approval
            // with no feedback is byte-identical to the pre-2026-07-30 request.
            body: JSON.stringify(
              feedback.trim() ? { feedback: feedback.trim() } : {},
            ),
          },
        );
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as {
            error?: string;
            state?: string;
          };
          // A link that died between load and submit re-renders as that state
          // rather than showing an inline error over a stale page.
          if (
            err.state === "EXPIRED" ||
            err.state === "REVOKED" ||
            err.state === "NOT_ENABLED" ||
            err.state === "NOT_READY"
          ) {
            setState({ kind: err.state });
            return;
          }
          setActionError(err.error ?? "Something went wrong. Please try again.");
          return;
        }
        const data = (await res.json()) as PublicReviewActionResponse;
        // Re-fetch so the page reflects the authoritative server state,
        // including an idempotent replay (applied: false).
        void data;
        await load();
      } catch {
        setActionError("Something went wrong. Please try again.");
      } finally {
        setSubmitting(false);
      }
    },
    [token, load],
  );

  if (state.kind === "LOADING") {
    return (
      <DossierNotice line1="Opening" line2="the file">
        <div className="dsr-loader">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Loading review"
            size={24}
          />
        </div>
      </DossierNotice>
    );
  }

  if (state.kind !== "READY") {
    const n = NOTICES[state.kind];
    return <DossierNotice line1={n.line1} line2={n.line2} body={n.body} />;
  }

  return (
    <DossierReview
      review={state.review}
      onDecide={(action, feedback) => void act(action, feedback)}
      submitting={submitting}
      actionError={actionError}
    />
  );
}
