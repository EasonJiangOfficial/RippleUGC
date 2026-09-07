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
  // The four fields the page gained on 2026-08-23. They are what the owner
  // asked for ("captions should show up, hashtags, etc" / "if there's a
  // reference video attached then it should show up with the stats"), so a
  // harness that omitted them would be capturing the old page.
  hashtags: ["#ad", "#skincare", "#glowup", "#morningroutine"],
  platforms: ["INSTAGRAM"],
  scheduledAt: "2026-08-01T09:30:00.000Z",
  // Null in BASE because null is the NORMAL case: 1 of 925 tokened posts has a
  // reference. The `pending-reference` state below overrides it.
  reference: null,
} as const;

/**
 * A reference video with live stats. Third-party public post, exactly what the
 * wire carries: a snapshot title/permalink/platform plus the metrics looked up
 * off the source row.
 */
const REFERENCE = {
  title: "I emailed every millionaire in the world",
  thumbnailUrl: HARNESS_POSTER,
  postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
  platform: "INSTAGRAM",
  creatorHandle: "steveknowsfr",
  hook: "I emailed every single millionaire in the world and asked them each for one dollar.",
  postedAt: "2026-07-24T00:39:25.000Z",
  viewCount: 15012,
  likeCount: 416,
  commentCount: 7,
} as const;

// The harness renders the free-rail case by default; the boosted variant sets
// this true through `over`. See PublicReviewView#approveSpendsCredits.
const APPROVE_SPENDS_CREDITS = false;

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
    approveSpendsCredits: APPROVE_SPENDS_CREDITS,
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
  // The owner's actual ask, and the state the redesign was judged on: the
  // decision surface WITH the evidence the creator worked from attached.
  "pending-reference": {
    label: "Awaiting a decision — reference video + live stats attached",
    response: { state: "OK", review: view("PENDING", { reference: REFERENCE }) },
  },
  // A real production shape: 6% of tokened posts publish with an EMPTY
  // description, so the hashtags are the entire caption.
  "pending-no-caption": {
    label: "Awaiting a decision — no caption, hashtags only",
    response: { state: "OK", review: view("PENDING", { caption: "   " }) },
  },
  // The composition has to survive a caption that runs long — the display ramp
  // must not push the evidence off the page.
  "pending-long-caption": {
    label: "Awaiting a decision — very long caption",
    response: {
      state: "OK",
      review: view("PENDING", {
        caption:
          "Okay so I have been using this serum every single morning for three straight weeks now and I genuinely did not expect to be filming this video, because I have tried what feels like every single product in this category and none of them did anything at all. " +
          "The texture is the part nobody talks about: it sinks in immediately, there is no film left behind, and it sits under sunscreen without pilling, which is the single thing that made me abandon the last four serums I bought. " +
          "Week one I noticed nothing. Week two the texture around my jaw settled down. Week three is when people started asking me what I had changed, and that is the only endorsement I actually trust. " +
          "Full ingredient list and the discount code are in my bio, and I will keep filming this every month so you can see whether it holds up.",
      }),
    },
  },
  // Approve is WITHHELD, with the reason beside the disabled button: nobody
  // should sign off on a video they could not watch.
  "pending-no-video": {
    label: "Awaiting a decision — the video will not play, Approve withheld",
    response: {
      state: "OK",
      review: view("PENDING", { videoUrl: null, thumbnailUrl: null }),
    },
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
