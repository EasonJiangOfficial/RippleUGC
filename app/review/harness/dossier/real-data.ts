/**
 * REAL rows, copied out of the local disposable copy of production
 * (`ripple_live_copy`) on 2026-08-23. Nothing here is invented: campaign
 * names, creator display names, captions, hashtags, schedule times, platform
 * enums, CDN media paths and the reference video's metrics are all verbatim
 * from `ScheduledPost` / `Campaign` / `User` / `Video` / `TrendVideo`.
 *
 * A design candidate built on fixtures proves nothing — the owner's complaint
 * is that the REAL page is bland, so the candidate has to survive the real
 * (often thin) content. Post A's caption really is four characters long.
 *
 * Privacy: every field below is one the public wire is already allowed to
 * carry, or one recon cleared. NOTHING from the denylist is here — no email,
 * no account handle, no token, no internal id, no pay, no raw PostStatus.
 * The `creatorHandle` on the reference is a THIRD-PARTY public creator whose
 * post is a public Instagram permalink, labelled as a reference so it can
 * never be mistaken for the submitting creator.
 */
import type { PublicReviewView } from "@/lib/review-link/types";

const CDN = "https://media.rippleugc.com";

/**
 * Post A — Launchpoint / Raden Ali. Genuinely awaiting a decision in the
 * copy (`PENDING_APPROVAL`), and it has NO reference video attached, which
 * is the common case: 1 of 925 tokened posts has one.
 */
const LAUNCHPOINT: PublicReviewView = {
  status: "PENDING",
  availableActions: ["APPROVE", "DENY", "FEEDBACK"],
  campaignName: "Launchpoint",
  creatorName: "Raden Ali",
  caption: "yooo",
  hashtags: ["#ugc", "#ugccreator", "#aiugc", "#usergeneratedcontent"],
  platforms: ["YOUTUBE"],
  scheduledAt: "2026-08-23T05:07:00.000Z",
  expiresAt: "2026-08-30T01:08:18.648Z",
  videoUrl: `${CDN}/cmr2nzff10000l204x0cbm1ch/dtss5wn5198hwrlhy93uamjm.MOV`,
  thumbnailUrl: `${CDN}/thumbs/cmr2nzff10000l204x0cbm1ch/dtss5wn5198hwrlhy93uamjm.jpg`,
  submittedFeedback: null,
  reference: null,
  // Neither of these real posts is on the boosted rail, so Approve costs the
  // creator nothing. See PublicReviewView#approveSpendsCredits.
  approveSpendsCredits: false,
};

/**
 * Post B — Phrasly / Eason Jiang. The ONLY row in the whole copy that has
 * both a review link and a reference video, so its reference block is real
 * data rather than a mock: TrendVideo `cmt0zsc5o0178my0o101xomnm`,
 * @steveknowsfr on Instagram, 15,012 views / 416 likes / 7 comments.
 *
 * Its live post status is FAILED (which the public mapper coarsens to
 * CLOSED). It is rendered PENDING here on purpose: the point of this state
 * is to show the decision surface WITH evidence attached, and no row exists
 * that is both pending and referenced. The DATA is real; the decision state
 * is the one a live pending link would be in.
 */
const PHRASLY: PublicReviewView = {
  status: "PENDING",
  availableActions: ["APPROVE", "DENY", "FEEDBACK"],
  campaignName: "Phrasly",
  creatorName: "Eason Jiang",
  caption: "WE all getting bread like this ✌️😭",
  hashtags: ["#studying", "#college", "#essays", "#students", "#viral"],
  platforms: ["YOUTUBE"],
  scheduledAt: "2026-08-20T22:53:00.000Z",
  expiresAt: "2026-08-27T22:45:01.672Z",
  videoUrl: `${CDN}/cmn3jgrxd0000wfow0hkv8m7e/xklqkd4cuys89az0lrp20w6r.MOV`,
  thumbnailUrl: `${CDN}/thumbs/cmn3jgrxd0000wfow0hkv8m7e/xklqkd4cuys89az0lrp20w6r.jpg`,
  submittedFeedback: null,
  reference: {
    title: "WE all getting bread like this ✌️😭",
    thumbnailUrl: `${CDN}/inspiration/example-videos/creator-cmpnf64xl0000jr04oq2fx0up-3967528885679129656.jpg`,
    postUrl: "https://www.instagram.com/reel/DcPfoArAYQ4/",
    platform: "INSTAGRAM",
    creatorHandle: "steveknowsfr",
    hook: "I emailed every single millionaire in the world and asked them each for one dollar.",
    postedAt: "2026-08-20T00:39:25.000Z",
    viewCount: 15012,
    likeCount: 416,
    commentCount: 7,
  },
  // Neither of these real posts is on the boosted rail, so Approve costs the
  // creator nothing. See PublicReviewView#approveSpendsCredits.
  approveSpendsCredits: false,
};

/** Every state this candidate can render, keyed by `?state=`. */
export const DOSSIER_STATES: Record<
  string,
  { readonly label: string; readonly review: PublicReviewView }
> = {
  pending: {
    label: "Awaiting a decision, no reference attached (Launchpoint)",
    review: LAUNCHPOINT,
  },
  reference: {
    label: "Awaiting a decision, reference video + live stats (Phrasly)",
    review: PHRASLY,
  },
  approved: {
    label: "Already decided through this link, with the note echoed back",
    review: {
      ...LAUNCHPOINT,
      status: "APPROVED",
      availableActions: [],
      submittedFeedback: "Looks great. Ship it.",
    },
  },
  "no-video": {
    label: "Video will not play: Approve is withheld, Deny is not",
    review: { ...PHRASLY, videoUrl: null, thumbnailUrl: null },
  },
};
