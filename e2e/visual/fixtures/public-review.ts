/**
 * Fixtures for the anonymous review page + the creator-side share affordance.
 *
 * Plain objects typed against the REAL wire types, never a query. See
 * `e2e/visual/README.md`.
 */
import type {
  PublicReviewView,
  ReviewLinkSurface,
} from "@/lib/review-link/types";
import { availableActionsFor } from "@/lib/review-link/public-view";

/**
 * A portrait poster, inline as a data URI.
 *
 * Local Chromium ships NO H.264 decoder and this repo carries no `.webm`
 * fixture, so a real playing video cannot be captured here. What the layout
 * actually depends on is the 9:16 intrinsic ratio — a portrait clip is ~330px
 * wide inside a 672px column, which is exactly the case the two-column grid and
 * the `max-h-[65vh] w-auto` sizing exist to handle. A 270x480 poster reproduces
 * that ratio faithfully, so the framing under test is genuinely exercised; only
 * the moving pixels are absent.
 */
export const HARNESS_POSTER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="270" height="480" viewBox="0 0 270 480">
       <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
         <stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#0f172a"/>
       </linearGradient></defs>
       <rect width="270" height="480" fill="url(#g)"/>
       <circle cx="135" cy="200" r="44" fill="none" stroke="#94a3b8" stroke-width="3"/>
       <path d="M122 178 L162 200 L122 222 Z" fill="#94a3b8"/>
       <text x="135" y="300" fill="#cbd5e1" font-family="system-ui" font-size="18"
             text-anchor="middle">Sample creative</text>
       <text x="135" y="326" fill="#64748b" font-family="system-ui" font-size="13"
             text-anchor="middle">9:16 portrait</text>
     </svg>`,
  );

const BASE = {
  campaignName: "Summer Glow Launch",
  caption:
    "Morning routine with the new serum — three weeks in and my skin has never looked better. Link in bio for 20% off ☀️ #ad #skincare",
  creatorName: "Ava Chen",
  // Intentionally a dead path: see HARNESS_POSTER. The poster carries the frame.
  videoUrl: "/harness/no-decoder-available.webm",
  thumbnailUrl: HARNESS_POSTER,
  submittedFeedback: null,
  expiresAt: "2026-08-02T12:00:00.000Z",
} as const;

function view(
  status: PublicReviewView["status"],
  over: Partial<PublicReviewView> = {},
): PublicReviewView {
  return {
    ...BASE,
    status,
    // Derived by the REAL server helper, so the harness cannot show buttons the
    // server would not offer (or hide ones it would).
    availableActions: availableActionsFor(status),
    ...over,
  };
}

/** Every state the page can render, keyed by the harness `?state=` param. */
export const HARNESS_REVIEW_STATES: Record<
  string,
  { readonly label: string; readonly response: unknown; readonly status?: number }
> = {
  // THE actionable screen: one OPTIONAL note, then Approve / Deny.
  //
  // 2026-07-30: the note used to be a third button ("Deny with feedback") that
  // swapped the whole panel for a textarea, which made writing anything down an
  // ALTERNATIVE to approving. Owner: "feedback should not be tied to deny or
  // approve status ... an additional thing that could be added on top". The box
  // is now always visible, always optional, and rides with either decision.
  pending: {
    label: "Awaiting a decision — optional feedback + Approve / Deny",
    response: { state: "OK", review: view("PENDING") },
  },
  approved: {
    label: "Approved (decision recorded, not yet live)",
    response: { state: "OK", review: view("APPROVED") },
  },
  // The combination that was IMPOSSIBLE before 2026-07-30: a reviewer who is
  // happy with the video AND has something to pass on. `rejectionReason` could
  // never hold this (the approve path nulls it), so the note lives on
  // `reviewFeedback` and is echoed back here.
  "approved-with-feedback": {
    label: "Approved WITH a note — the newly-possible combination",
    response: {
      state: "OK",
      review: view("APPROVED", {
        submittedFeedback:
          "Really strong — for the next one, try holding the product up at the very start so it lands in the first second.",
      }),
    },
  },
  // FIX 1 (2026-07-29): the owner-reported bug. Every campaign in production
  // has `approvalMode: "NONE"`, so a post never enters PENDING_APPROVAL and
  // goes straight to SCHEDULED — this is what that looks like now that it no
  // longer claims "Approved". Distinct from `approved` above on purpose: same
  // underlying post status (SCHEDULED), different, honest copy.
  "scheduled-no-approval": {
    label: "Scheduled — no approval was ever required (the owner's bug)",
    response: {
      state: "OK",
      review: view("SCHEDULED_NO_APPROVAL_NEEDED"),
    },
  },
  // FIX 1b (2026-07-30): the SAME underlying post status (SCHEDULED) as
  // `scheduled-no-approval` above, but the post is past due with no
  // `publishJobId` — measured on 4 of 64 live links, including the owner's own
  // row. The card above would tell this reviewer the video is "on its way as
  // scheduled", which is false. This one drops the schedule claim and keeps
  // only the provable half. Captured side by side so the two are compared.
  "no-approval-stalled": {
    label: "No approval needed — dispatch NOT in flight (past due, unenqueued)",
    response: {
      state: "OK",
      review: view("NO_APPROVAL_NEEDED"),
    },
  },
  denied: {
    label: "Denied with no reason given",
    response: { state: "OK", review: view("DENIED") },
  },
  "changes-requested": {
    label: "Denied with feedback",
    response: {
      state: "OK",
      review: view("CHANGES_REQUESTED", {
        submittedFeedback:
          "Great energy, but the product name is inaudible at 0:04 — could you re-record that line?",
      }),
    },
  },
  // The honest status for a post that was never awaiting a decision. This is
  // the majority case in production and the one that must NOT say "Approved".
  "already-published": {
    label: "Already live — no decision to make",
    response: { state: "OK", review: view("ALREADY_PUBLISHED") },
  },
  // 2026-08-19: the reviewer's view while the FINAL CUT does not exist yet —
  // the post is out at an editor, or a delivered cut has not been accepted.
  // Captured next to `revoked` on purpose: those two used to be the SAME screen
  // ("this link has been turned off"), which was simply false here.
  "not-ready": {
    label: "No finished cut yet — out at an editor (never shows raw clips)",
    response: { state: "NOT_READY" },
  },
  revoked: { label: "Revoked link", response: { state: "REVOKED" } },
  expired: { label: "Expired link", response: { state: "EXPIRED" } },
  invalid: { label: "Unknown token", response: { error: "Not found" }, status: 404 },
};

/** States of the creator-side share affordance (`ReviewLinkShare`). */
export const HARNESS_SHARE_STATES: ReadonlyArray<{
  readonly label: string;
  readonly note: string;
  readonly link: ReviewLinkSurface;
}> = [
  {
    label: "ACTIVE — the normal state after a video is attached",
    note: "URL is clickable; the copy button reveals on hover / focus.",
    link: {
      state: "ACTIVE",
      url: "https://app.rippleugc.com/review/9f2c1ad4e7b60358cc41d92fbe7a1064",
      expiresAt: "2026-08-02T12:00:00.000Z",
    },
  },
  {
    label: "EXPIRED",
    note: "No URL is rendered at all — nothing dead is copyable.",
    link: { state: "EXPIRED", url: null, expiresAt: null },
  },
  {
    label: "REVOKED",
    note: "Deliberately switched off; distinct from expiry.",
    link: { state: "REVOKED", url: null, expiresAt: null },
  },
  {
    label: "NONE — attached before auto-minting shipped",
    note: "Eligible but no token yet. Not an error state.",
    link: { state: "NONE", url: null, expiresAt: null },
  },
];
