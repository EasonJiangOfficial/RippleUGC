"use client";

/**
 * Visual harness for the REVIEW OUTCOME loop on the REAL
 * `components/posts/PlannerSlideout.tsx`.
 *
 * Six states, each a claim about what a creator reads on screen:
 *
 *   ?state=denied            a denied post WITH targets — the existing-post
 *                            view. Denial + amber feedback + resubmit.
 *   ?state=denied-draft      THE OWNER'S ROW: the same denial on a TARGET-LESS
 *                            planner draft, which takes the COMPOSE branch. The
 *                            denial banner never rendered here at all, which is
 *                            why "where does it show up on the post planner
 *                            slide out?" had the answer "nowhere".
 *   ?state=denied-no-note    denied with NO feedback — must say so rather than
 *                            leaving an empty area that reads as a load failure.
 *   ?state=denied-same-video THE 2026-07-31 CASE: denied, and the creator has
 *                            NOT replaced the video yet
 *                            (`reviewDecidedVideoId` === the attached video).
 *                            "Resubmit for review" must be DISABLED with the
 *                            reason on screen — the owner's "I just hit
 *                            resubmit without doing anything and it worked".
 *                            Disabled, never hidden: a control that vanishes
 *                            with no explanation reads as a bug.
 *   ?state=denied-same-video-draft
 *                            the same block on the TARGET-LESS row, because
 *                            that branch is a different render path and has
 *                            silently missed three fixes in a row.
 *   ?state=accepted          a RECORDED public-link approval: the Accepted tag,
 *                            with the reviewer's note alongside it.
 *   ?state=accepted-no-note  the same approval with no note.
 *   ?state=no-decision       an ordinary SCHEDULED post with NO decision on
 *                            file. The panel must render NOTHING — this is the
 *                            #1173 case and the majority of rows.
 *
 * The REAL component is imported, never copied. `window.fetch` is stubbed, so
 * nothing here reaches an endpoint or the (production) database; in particular
 * the resubmit PATCH is stubbed, so a capture can never move a real post.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-review";

const IG_ACCOUNT = {
  id: "acct-1",
  platform: "INSTAGRAM",
  username: "harness_creator",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#6366f1",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  brand: null,
  requiredPlatforms: [],
};

const NOTE =
  "Love the energy, but the hook takes too long — cut straight to the product " +
  "at 0:02 and drop the intro card. Everything after that is great.";

/** TARGET-LESS states take the compose branch; that is the whole point. */
const DRAFT_STATES = new Set(["denied-draft", "denied-same-video-draft"]);

/** The video every fixture has attached. */
const VIDEO_ID = "harness-video-1";

/**
 * States where the creator has NOT replaced the video yet — the anchor names
 * the video that is still attached, so the resubmit must be refused.
 */
const SAME_VIDEO_STATES = new Set([
  "denied-same-video",
  "denied-same-video-draft",
]);

function fixture(state: string) {
  const denied = state.startsWith("denied");
  const accepted = state.startsWith("accepted");
  const withNote =
    state === "denied" ||
    state === "denied-draft" ||
    state === "accepted" ||
    SAME_VIDEO_STATES.has(state);
  const isDraft = DRAFT_STATES.has(state);

  const status = denied ? "REJECTED" : "SCHEDULED";

  return {
    id: POST_ID,
    description:
      "Three things I wish I knew before switching to the new serum ☀️",
    script: null,
    hashtags: "#skincare #routine",
    status,
    // On a DENIAL both columns hold the same string (that is what keeps every
    // pre-existing rejectionReason consumer working). On an APPROVAL only
    // reviewFeedback can hold it — rejectionReason is nulled by the core.
    rejectionReason: denied && withNote ? NOTE : null,
    reviewFeedback: withNote ? NOTE : null,
    // The PROVENANCE. Without this pair the Accepted tag must not render, no
    // matter what the status says.
    reviewDecidedVia: state === "no-decision" ? null : "PUBLIC_LINK",
    reviewDecidedAt:
      state === "no-decision" ? null : new Date(Date.now() - 3600_000).toISOString(),
    // WHICH video that decision was about. Equal to the attached video ⇒ the
    // creator has changed nothing ⇒ the resubmit is refused. NULL everywhere
    // else, which is the legacy/decision-superseded shape and stays allowed.
    reviewDecidedVideoId: SAME_VIDEO_STATES.has(state) ? VIDEO_ID : null,
    videoId: VIDEO_ID,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    video: {
      id: VIDEO_ID,
      filename: "serum-routine-final.webm",
      sizeBytes: "104857600",
      mimeType: "video/webm",
    },
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#6366f1",
      brandId: null,
    },
    creatorRequireApproval: true,
    targets: isDraft
      ? []
      : [
          {
            id: "target-1",
            status: accepted ? "SCHEDULED" : status,
            publishedAt: null,
            viewCount: null,
            platformPostId: null,
            connectedAccount: IG_ACCOUNT,
            metrics: null,
          },
        ],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: {
      state: "ACTIVE" as const,
      url: "https://ripple.example.invalid/review/harness-token-abc123",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

function installStubFetch(state: string) {
  const post = fixture(state);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : (input as Request).url ?? input,
    );
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    if (url.includes(`/api/posts/${POST_ID}`)) {
      // A resubmit PATCH is applied to the in-memory fixture and echoed back,
      // so CLICKING it in a capture produces the real post-resubmit render.
      // Nothing leaves the browser — this stub is the only "server" in play.
      if (method === "PATCH") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        // Mirrors the route: `resubmitForReview` is now the ONLY resubmit
        // signal (REJECTED → SCHEDULED left USER_TRANSITIONS), it always lands
        // at PENDING_APPROVAL, and it clears the whole prior decision INCLUDING
        // the video anchor.
        if (body.resubmitForReview === true) {
          post.status = "PENDING_APPROVAL";
          post.rejectionReason = null;
          post.reviewFeedback = null;
          post.reviewDecidedVia = null;
          post.reviewDecidedAt = null;
          post.reviewDecidedVideoId = null;
          for (const t of post.targets) t.status = "PENDING_APPROVAL";
        }
      }
      return jsonResponse(post);
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function ReviewOutcomeStates({ state }: { state: string }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });

  const session = {
    user: {
      id: "harness-creator",
      name: "Harness Creator",
      email: "harness-creator@example.invalid",
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId="camp-1"
            campaignName="Personal Brand"
            campaignColor="#6366f1"
            campaignAccounts={[IG_ACCOUNT]}
            campaigns={[OWN_CAMPAIGN]}
            existingPostId={POST_ID}
            prefillDate={new Date(
              Date.now() + 2 * 24 * 60 * 60 * 1000,
            ).toISOString()}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
