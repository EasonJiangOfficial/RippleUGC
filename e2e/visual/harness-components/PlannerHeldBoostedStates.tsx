"use client";

/**
 * Visual harness for a Boosted post under the approval model (spec 2.1, 2.7,
 * B8, B13), on the REAL `PostPlannerTable` and `PlannerSlideout`.
 *
 * A HELD Boosted post is already scheduled with Swello; approval only opens the
 * posting gate, and it has a deadline. What the creator must SEE:
 *
 *   ?state=board      the planner rows: held (with Swello's per-platform
 *                     times), held and about to lapse, held but not at Swello
 *                     yet, at Swello, refused, and an ordinary post.
 *   ?state=held       the slideout of a held post: the "Waiting for approval ·
 *                     approve by <deadline, ET>" chip, an Approve button with no
 *                     cost, Swello's time on each account.
 *   ?state=too-late   a held post taken off the schedule for want of approval.
 *   ?state=closing    a held post past its 3h approval cutoff, still at Swello
 *                     (coming off the schedule within minutes).
 *   ?state=at-swello  an approved post at Swello with each platform's time.
 *   ?state=refused    a FAILED post: no per-target Retry, Reschedule offered.
 *   ?state=held-resave | blocked-resave | refused-resave
 *                     the slideout whose Change Time -> Update the capture
 *                     DRIVES, so the toast on screen is the real one for a held,
 *                     blocked or refused save (never "Post rescheduled!").
 *
 * Imported, never copied (fidelity level 3). Only `window.fetch` is stubbed, so
 * nothing reaches a real endpoint, and `/self-approve` and every PATCH are
 * stubbed so a capture can never move a real post.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { HELD_CAMPAIGNS, heldBoardPosts, heldSlideoutPost } from "@/e2e/visual/fixtures/planner-held-boosted";

const POST_ID = "harness-held-post";
const IG = { id: "acc-INSTAGRAM", platform: "INSTAGRAM", username: "ripple.ig", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER" };
const TT = { id: "acc-TIKTOK", platform: "TIKTOK", username: "ripple.tt", boostedFacebookCrosspost: null, tokenExpiresAt: null, provider: "PARTNER" };
const CAMPAIGN = { id: "camp-boosted", name: "Boosted Deal", color: "#a855f7", connectedAccounts: [IG, TT], brandId: null, brand: null, requiredPlatforms: [], fulfilment: "BOOSTED" as const };

const RESAVE_ANSWERS: Record<string, { status: number; body: unknown }> = {
  "held-resave": { status: 200, body: { success: true, rescheduled: true, held: true, swello: "RECEIPT_PENDING" } },
  "blocked-resave": { status: 202, body: { success: true, rescheduled: true, held: true, swello: "BLOCKED", scheduleWarning: "Your new time is saved, but it was not sent to the posting partner yet. You do not have enough credits to schedule this Boosted post. Add credits, then try again." } },
  "refused-resave": { status: 409, body: { error: "The posting partner did not take that time. Pick a new time to send it again.", code: "SWELLO_REFUSED", held: true, swello: "REFUSED" } },
};

function installStubFetch(state: string) {
  const slideoutState = state.endsWith("-resave") ? "held" : state;
  const post = state === "board" ? null : heldSlideoutPost(slideoutState);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const method = (init?.method ?? "GET").toUpperCase();
    const json = (body: unknown, status = 200) => {
      const text = JSON.stringify(body);
      return { ok: status < 400, status, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => text } as unknown as Response;
    };
    if (url.includes("/api/campaigns")) return json(HELD_CAMPAIGNS);
    if (url.includes("/api/user/plan")) return json({ isPro: true });
    if (url.includes("/self-approve")) return json({ ok: true, held: false, swello: "AT_SWELLO" });
    if (method === "PATCH") {
      const answer = RESAVE_ANSWERS[state];
      if (answer) return json(answer.body, answer.status);
      return json({});
    }
    if (url.includes(`/api/posts/${POST_ID}`)) return json(post);
    if (url.includes("/api/posts")) return json(heldBoardPosts());
    return json({});
  }) as typeof fetch;
}

/**
 * The toast layer, portaled to <body>. In the app it is mounted by AppLayout
 * outside the page's stacking context; mounted inside the harness page it sits
 * under the slideout (z-[101]) however high its own z-index is, and the capture
 * would show no toast at all.
 */
function BodyToasts() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(<ToastWrapper />, document.body) : null;
}

export function PlannerHeldBoostedStates({ state }: { state: string }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });
  const session = { user: { id: "harness-creator", name: "Harness Creator", email: "harness-creator@example.invalid" }, expires: "2099-01-01T00:00:00.000Z" };

  if (state === "board") {
    return (
      <SessionProvider session={session as never}>
        <ToastProvider>
          <BodyToasts />
          <PostPlannerTable onRowClick={() => {}} />
        </ToastProvider>
      </SessionProvider>
    );
  }
  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <BodyToasts />
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId="camp-boosted"
            campaignName="Boosted Deal"
            campaignColor="#a855f7"
            campaignAccounts={[IG, TT]}
            campaigns={[CAMPAIGN]}
            prefillDate={new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()}
            existingPostId={POST_ID}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
