"use client";

/**
 * Visual harness for the CREATOR-SIDE "Require approval before publishing"
 * toggle on the REAL `components/posts/PlannerSlideout.tsx`.
 *
 * Owner 2026-10-22: *"make require approval off by defualt instead of on"*
 * (supersedes the 2026-07-29 default-ON directive). Three states have to be
 * SEEN, not merely unit-tested, because each one is a claim about what the
 * creator reads on screen:
 *
 *   ?state=off     the composer as it opens — toggle OFF, "Schedule", and
 *                  "Post now" usable.
 *   ?state=on      the same composer after the toggle is switched ON (the
 *                  capture clicks it) — "Post now" locked out and the schedule
 *                  field relabelled "Publish no earlier than" (with approval on
 *                  the server forces a 5-minute floor and ignores postNow, so a
 *                  live-looking "Post now" would lie).
 *   ?state=held    an existing PENDING_APPROVAL post, which before this change
 *                  rendered a grey/"default" badge, could not be edited, and
 *                  had no way forward at all. It must now read as an action
 *                  item and carry the "Approve & schedule" release control.
 *
 * The REAL component is imported, never copied. `window.fetch` is stubbed for
 * the handful of endpoints the mounted tree touches, so nothing here reaches a
 * real endpoint or the (production) database — in particular the
 * `/self-approve` POST is stubbed, so a screenshot can never release a real
 * post to a real social account.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { NEW_POST_REQUIRE_APPROVAL } from "@/lib/posts/new-post-defaults";

const POST_ID = "harness-post-held";

/**
 * States added 2026-07-30 for the EXISTING-POST toggle (the owner bug: #1198
 * rendered the control only in the compose form, so a post that already existed
 * could not have its approval changed at all):
 *
 *   ?state=existing-off   a live SCHEDULED post, approval OFF — the exact state
 *                         the owner was stuck in. The toggle must be PRESENT
 *                         here; before this change there was nothing to click.
 *   ?state=existing-on    the same post with the flag persisted ON.
 *   ?state=held           now ALSO carries the toggle, so a held post shows both
 *                         ways out: "Approve & schedule" (release it now) and
 *                         the toggle (drop the requirement entirely).
 *
 * All three mount the existing-post view, so they need `existingPostId`.
 */
const EXISTING_STATES = new Set([
  "existing-off",
  "existing-on",
  // Owner 2026-10-17: an APPROVED, scheduled post — the toggle is ON and locked.
  "existing-approved",
  "held",
  "held-editing",
  "draft-off",
  "draft-on",
  // The row POST /api/posts/draft mints today: it must mount the stubbed row so
  // the capture reads the PERSISTED flag, not the compose form's local default.
  "draft-fresh",
]);

/**
 * States added 2026-07-30 (round 3 of the SAME owner bug) for the shape that
 * actually broke: a planner-created draft row with ZERO TARGETS.
 *
 *   ?state=draft-off  the owner's post, verbatim — a real ScheduledPost whose
 *                     `creatorRequireApproval` column is null. A target-less row
 *                     takes the `isBlankDraftMode` branch and renders the
 *                     COMPOSE form, so the control on screen is the compose
 *                     toggle. It must read OFF. It rendered ON through #1198 and
 *                     #1199 — the toggle was local state with no writer but the
 *                     user's click, so it could never agree with the row.
 *   ?state=draft-on   the same draft with the column persisted true: toggle ON,
 *                     "Post now" locked out, and the schedule field relabelled
 *                     "Publish no earlier than".
 *
 * These are the states that must be SEEN. Every earlier capture fixtured a
 * post with targets, which is why two rounds of screenshots looked correct
 * while the reported surface stayed broken.
 */
const DRAFT_STATES = new Set(["draft-off", "draft-on", "draft-fresh"]);

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

const IG_ACCOUNT = {
  id: "acct-1",
  platform: "INSTAGRAM",
  username: "harness_creator",
  boostedFacebookCrosspost: null, tokenExpiresAt: null,
  provider: "POST_FOR_ME",
};

/** An OWN campaign — brandId null, which is what enables the creator toggle. */
const OWN_CAMPAIGN = {
  id: "camp-1",
  name: "Personal Brand",
  color: "#6366f1",
  connectedAccounts: [IG_ACCOUNT],
  brandId: null,
  brand: null,
  requiredPlatforms: [],
};

/** A post HELD by the creator's own toggle, with a real target. */
function heldPost(state: string) {
  // A SCHEDULED post is the "existing-*" shape: not held, its targets live, and
  // (for existing-on) the flag persisted true. `brandId: null` on the campaign
  // is what lets the toggle render — a brand-owned campaign hides it, because
  // there the brand's setting decides and the flag is never read.
  const isDraft = DRAFT_STATES.has(state);
  // `draft-on` is a HELD draft (the flag is persisted true, so the row sits at
  // PENDING_APPROVAL — that is what the PATCH route does on the rising edge).
  // `draft-fresh` is the shape POST /api/posts/draft now creates: the flag
  // persisted as NEW_POST_REQUIRE_APPROVAL (FALSE since owner 2026-10-22 —
  // approval is opt-in) on a SCHEDULED row. It is what every planner "+ Add"
  // row looks like the moment the slide-out opens on it, and it must render the
  // toggle OFF.
  const scheduled =
    state === "existing-off" ||
    state === "existing-on" ||
    state === "existing-approved" ||
    state === "draft-off" ||
    state === "draft-fresh";
  const status = scheduled ? "SCHEDULED" : "PENDING_APPROVAL";
  const flag =
    state === "draft-off"
      ? // The owner's row verbatim: the column was NEVER written. `null` and
        // `false` both mean "no hold", and `null` is what production holds.
        null
      : state === "draft-fresh"
        ? NEW_POST_REQUIRE_APPROVAL
        : state !== "existing-off";
  return {
    id: POST_ID,
    description:
      "Three things I wish I knew before switching to the new serum ☀️",
    script: null,
    hashtags: "#skincare #routine",
    status,
    approvalReady: state !== "held-editing",
    creativePhase: state === "held-editing" ? "EDITING" : "FEEDBACK",
    editClaimDueAt: state === "held-editing" ? new Date(Date.now()+86400000).toISOString() : null,
    rejectionReason: null,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    video: state === "held-editing" ? null : {
      id: "harness-video-1",
      filename: "serum-routine-final.mp4",
      sizeBytes: "104857600",
      mimeType: "video/mp4",
    },
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Personal Brand",
      color: "#6366f1",
      brandId: null,
    },
    creatorRequireApproval: flag,
    // The decision anchor the PATCH route locks the OFF direction on.
    reviewDecidedVideoId: state === "existing-approved" ? "harness-video-1" : null,
    // ZERO targets for the draft states — that emptiness is precisely what
    // routes the slide-out into the compose form, and it is the case no
    // previous fixture covered.
    targets: isDraft
      ? []
      : [
          {
            id: "target-1",
            status,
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
    // Owner 2026-10-23 ("do A"): the server sends a link ONLY while approval
    // is on, so approval off renders no card at all.
    reviewLink: state === "held-editing" || flag !== true ? null : HARNESS_LINK,
  };
}

const HARNESS_LINK = {
  state: "ACTIVE" as const,
  url: "https://ripple.example.invalid/review/harness-token-abc123",
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
};

function installStubFetch(state: string) {
  const post = heldPost(state);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : (input as Request).url ?? input,
    );
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    // The creator's "Require approval by default" (off, the shipped default).
    if (url.includes("/api/user/profile")) return jsonResponse({ requireApprovalByDefault: false });
    // Stubbed release: a capture must never move a real post.
    if (url.includes("/self-approve")) return jsonResponse({ ok: true });
    if (url.includes(`/api/posts/${POST_ID}`)) {
      // A PATCH carrying the approval flag is applied to the in-memory fixture
      // and echoed back, so CLICKING the toggle in a capture produces the real
      // post-save render (the component re-reads the row after saving). Nothing
      // leaves the browser — this stub is the only "server" in play.
      if (method === "PATCH") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (typeof body.creatorRequireApproval === "boolean") {
          const next = body.creatorRequireApproval
            ? "PENDING_APPROVAL"
            : "SCHEDULED";
          post.creatorRequireApproval = body.creatorRequireApproval;
          post.status = next;
          // Off revokes (no card); on restores a link.
          post.reviewLink = body.creatorRequireApproval ? HARNESS_LINK : null;
          // The route demotes/promotes the post's TARGETS under the same lock,
          // so the fixture must too — otherwise the capture would show a held
          // post whose accounts still read "SCHEDULED", i.e. exactly the
          // inconsistent shape this feature exists to prevent.
          for (const t of post.targets) t.status = next;
        }
      }
      return jsonResponse(post);
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerCreatorApprovalStates({ state }: { state: string }) {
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

  const mountsExistingPost = EXISTING_STATES.has(state);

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
            prefillDate={new Date(
              Date.now() + 2 * 24 * 60 * 60 * 1000,
            ).toISOString()}
            {...(mountsExistingPost ? { existingPostId: POST_ID } : {})}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
