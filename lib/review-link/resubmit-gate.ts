/**
 * "May this denied post be sent back for review?" — ONE predicate, shared by
 * the server that enforces it and the two client surfaces that explain it.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * OWNER 2026-07-31, verbatim: "for resubmitting for review it should make the
 * user change the video and reupload a new one, right now I just hit resubmit
 * without doing anything and it worked, you need to think out this feature
 * more".
 *
 * Resubmitting the identical cut asks the reviewer to re-watch the exact video
 * they already denied. Nothing in the system could detect that before
 * `ScheduledPost.reviewDecidedVideoId` existed: `reviewDecidedVia` /
 * `reviewDecidedAt` record THAT a decision happened, never WHAT IT WAS ABOUT.
 *
 * THE SERVER IS THE AUTHORITY. `PATCH /api/posts/[id]` runs this and 409s; the
 * disabled button on the two creator surfaces is a courtesy that explains the
 * refusal before it happens. They share this module precisely so the copy the
 * creator reads and the rule the route enforces cannot drift — the class of
 * split-brain that produced three divergent reference-video previews (#1202).
 *
 * WHY A DISABLED BUTTON AND NOT A HIDDEN ONE: the owner has objected before to
 * affordances that vanish with no explanation. A missing button reads as a bug;
 * a disabled one with `reason` next to it reads as an instruction.
 * ────────────────────────────────────────────────────────────────────────────
 */

/** Shown when the post has no video attached at all — nothing to review. */
export const RESUBMIT_NEEDS_VIDEO_MESSAGE =
  "Attach a video before sending this post back for review.";

/** Shown when the attached video is the very one the reviewer decided on. */
export const RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE =
  "Replace the video first: this is the same cut the reviewer already decided on.";

/**
 * Structural, not a Prisma payload, so a route, a client component and a unit
 * test can all satisfy it.
 *
 * `videoId` and `video.id` are BOTH accepted because the two payload shapes in
 * play genuinely differ: the PATCH route holds a raw row (`videoId`), while
 * `GET /api/posts/[id]` ships the joined `video` object alongside the raw
 * column. Reading only one of them would silently pass the gate on the other
 * surface — the exact vacuous-check failure this module exists to prevent.
 */
export interface ResubmitGateInput {
  readonly videoId?: string | null;
  readonly video?: { readonly id?: string | null } | null;
  /** The video the recorded decision was about. NULL = no anchor on file. */
  readonly reviewDecidedVideoId?: string | null;
}

export type ResubmitGate =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

/** The post's currently attached video id, from either payload shape. */
export function attachedVideoIdOf(post: ResubmitGateInput): string | null {
  return post.videoId ?? post.video?.id ?? null;
}

/**
 * The rule, in one place.
 *
 * A NULL `reviewDecidedVideoId` ALLOWS the resubmit. That is deliberate and it
 * is the honest reading: no anchor is on file, so we cannot claim the video is
 * unchanged. It covers rows decided before this column existed (production has
 * exactly one) and rows whose decision was superseded by a video swap, which
 * clears the anchor precisely because the video demonstrably changed. Refusing
 * on NULL would instead punish a creator who HAS already replaced their video.
 *
 * ⚠️ THAT LIST WAS ONCE WRONG, AND IT MADE THIS GATE VACUOUS FOR EVERY BRAND
 * REJECTION (fixed 2026-08-13). The anchor's only writer used to be the
 * anonymous public link, so EVERY authenticated denial — in-app, the VA
 * brand-decision route, the Discord and Slack webhooks, all of which route
 * through `handleApprovalDecision` — left NULL here and this function answered
 * `allowed: true` on the untouched cut: the owner's original bug report,
 * verbatim, still live. `handleApprovalDecision` now stamps the anchor inside
 * both of its atomic claims (lib/messaging/index.ts), so NULL again means only
 * what the paragraph above says. IF A NEW DECISION PATH IS EVER ADDED, IT MUST
 * STAMP THE ANCHOR — this gate cannot detect a decision that did not record
 * what it was about, and it fails OPEN.
 */
export function resubmitGateFor(post: ResubmitGateInput): ResubmitGate {
  const videoId = attachedVideoIdOf(post);
  if (videoId == null) {
    return { allowed: false, reason: RESUBMIT_NEEDS_VIDEO_MESSAGE };
  }
  if (videoId === (post.reviewDecidedVideoId ?? null)) {
    return { allowed: false, reason: RESUBMIT_NEEDS_NEW_VIDEO_MESSAGE };
  }
  return { allowed: true };
}
