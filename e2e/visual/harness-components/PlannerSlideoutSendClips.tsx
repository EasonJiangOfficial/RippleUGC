"use client";

/**
 * Visual harness for the "upload clips to your editor" control INSIDE the real
 * `components/posts/PlannerSlideout.tsx` — the post planner slide-out.
 *
 * Owner requirement: *"'Upload clips' must already work in the post planner
 * slideout for Max and Pro"*, for BOTH a single existing post and a blank
 * draft. The control renders `null` while access is loading, so "absent" and
 * "not yet answered" look identical in a screenshot. These cases stub
 * GET /api/creator/editors so the answer is known, and prove the control is
 * actually painted.
 *
 * Imported, not copied (fidelity level 3 in `e2e/visual/README.md`).
 * `window.fetch` is stubbed for every endpoint the mounted tree touches;
 * nothing here reaches a real endpoint or the (production) database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { sendClipsToEditorLabel } from "@/lib/editor/send-clips-copy";

const POST_ID = "harness-post-send-clips";

export type SendClipsCaseId =
  | "pro-existing"
  | "max-existing"
  | "blank-draft"
  | "locked";

interface CaseSpec {
  readonly editorName: string | null;
  readonly allowed: boolean;
  readonly hasAssignedEditor: boolean;
  /** Blank draft = no publish targets, so the slide-out renders the create form. */
  readonly targetless: boolean;
}

const CASES: Record<SendClipsCaseId, CaseSpec> = {
  // Pro, no editor assigned yet: allowed on plan alone, unnamed fallback copy.
  "pro-existing": {
    editorName: null,
    allowed: true,
    hasAssignedEditor: false,
    targetless: false,
  },
  // Max with an assigned editor: named copy.
  "max-existing": {
    editorName: "Priya",
    allowed: true,
    hasAssignedEditor: true,
    targetless: false,
  },
  // Blank draft (plan flow): create form, video already attached.
  "blank-draft": {
    editorName: "Priya",
    allowed: true,
    hasAssignedEditor: true,
    targetless: true,
  },
  // Lite with no editor: rendered but disabled, with the upgrade tooltip.
  locked: {
    editorName: null,
    allowed: false,
    hasAssignedEditor: false,
    targetless: false,
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const VIDEO = {
  id: "harness-video-1",
  filename: "morning-routine-raw.mp4",
};

function fixturePost(spec: CaseSpec) {
  return {
    id: POST_ID,
    description: "Morning routine w/ the new serum",
    script: null,
    hashtags: "#skincare #morningroutine",
    status: "SCHEDULED",
    // FILMING is the phase the hand-off is offered in.
    creativePhase: "FILMING",
    editorState: "NOT_STARTED",
    footageApprovedAt: null,
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    reviewDecidedAt: null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    video: VIDEO,
    videoUrl: null,
    campaign: {
      id: "camp-1",
      name: "Main Program",
      color: "#3b82f6",
      brandId: null,
    },
    creatorRequireApproval: false,
    targets: spec.targetless
      ? []
      : [
          {
            id: "t-1",
            status: "SCHEDULED",
            publishedAt: null,
            viewCount: null,
            platformPostId: null,
            connectedAccount: {
              id: "acct-1",
              platform: "INSTAGRAM",
              username: "harness_creator",
            },
            metrics: null,
          },
        ],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
  };
}

function installStubFetch(spec: CaseSpec) {
  const post = fixturePost(spec);
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/creator/editors")) {
      return jsonResponse({
        editors: [],
        sendClips: {
          allowed: spec.allowed,
          hasAssignedEditor: spec.hasAssignedEditor,
          editorName: spec.editorName,
          label: sendClipsToEditorLabel(spec.editorName),
        },
      });
    }
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    // ⛳ A METERED BALANCE, so the 2026-08-27 cost disclosure actually paints.
    // Owner: *"you need to mention the cost of editing in all these surfaces
    // involvign sendign clips to be edited into a vieo"* — the send control
    // now carries the price on its label and the sentence under it, and both
    // are READ from this payload (`editCostCredits` is `priceCredits("EDIT",
    // 1)` server-side). A harness that stubs `{}` here renders neither and
    // proves nothing about the copy.
    if (url.includes("/api/credits/balance")) {
      return jsonResponse({
        metered: true,
        plan: "PRO",
        balanceCredits: 38,
        monthlyAllotmentCredits: 60,
        postCostCredits: 0.5,
        editCostCredits: 4,
        accountStatus: "ACTIVE",
        currentCycleKey: "2026-08",
        lowBalance: false,
      });
    }
    if (url.includes(`/api/posts/${POST_ID}`)) return jsonResponse(post);
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutSendClips({
  caseId,
  withProvider = true,
}: {
  readonly caseId: SendClipsCaseId;
  readonly withProvider?: boolean;
}) {
  const spec = CASES[caseId] ?? CASES["pro-existing"];
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(spec);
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

  const slideout = (
    <PlannerSlideout
      open
      onClose={() => {}}
      campaignId="camp-1"
      campaignName="Main Program"
      campaignColor="#3b82f6"
      campaignAccounts={[
        {
          id: "acct-1",
          platform: "INSTAGRAM",
          username: "harness_creator",
          boostedFacebookCrosspost: null, tokenExpiresAt: null,
        },
      ]}
      prefillDate={new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()}
      existingPostId={POST_ID}
      onPostCreated={() => {}}
      onPostUpdated={() => {}}
    />
  );

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          {withProvider ? (
            <SendClipsAccessProvider>{slideout}</SendClipsAccessProvider>
          ) : (
            slideout
          )}
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
