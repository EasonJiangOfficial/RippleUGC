"use client";
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { SendClipsAccessProvider } from "@/components/posts/SendClipsAccess";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

// Transient local fixture. Every client request is synthetic; no real sends.
export function Harness() {
  useState(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const hasReference = params.get("reference") === "yes";
    const blank = params.get("blank") === "yes";
    const post = {
      id: "qa-reference-post", description: "Morning routine", script: null,
      hashtags: "", status: "SCHEDULED", creativePhase: "FILMING", editorState: "NOT_STARTED",
      editClaimDueAt: null, editDeliveryDueAt: null, footageApprovedAt: null,
      video: null, videoId: null, editedVideo: null, editedVideoId: null,
      openPaidEditRequest: false, videoUrl: null, createdAt: "2026-10-19T12:00:00Z",
      scheduledAt: "2026-10-23T18:00:00Z", isBrandSponsored: false, creatorRequireApproval: false,
      rejectionReason: null, reviewFeedback: null, reviewDecidedVia: null,
      reviewDecidedAt: null, approvalDecision: null, warmupScheduled: false,
      referenceVideoId: hasReference ? "qa-reference" : null,
      referenceVideoType: hasReference ? "TREND_VIDEO" : null,
      referenceVideoSnapshot: hasReference ? { title: "Reference example", platform: "TIKTOK", thumbnailUrl: null, videoUrl: null, createdAt: "2026-10-19T12:00:00Z" } : null,
      campaign: { id: "qa-campaign", name: "Demo deal", color: "#3b82f6", brandId: null },
      targets: blank ? [] : [{ id: "qa-target", status: "SCHEDULED", publishedAt: null,
        viewCount: null, platformPostId: null, metrics: null,
        connectedAccount: { id: "qa-account", platform: "INSTAGRAM", username: "demo_creator" } }],
      totalViews: 0, revenue: null, logs: [], reviewLink: { state: "NONE", url: null, expiresAt: null },
    };
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      let body: unknown = {};
      if (url.includes("/api/creator/editors")) body = {
        orgs: [], autoEditing: { enabled: true }, sendClips: {
          allowed: true, hasAssignedEditor: true, poolEligible: true,
          editorName: "Demo editor", label: "Send clips to Demo editor",
          editors: [{ userId: "qa-editor", name: "Demo editor", brandId: "" }],
          defaultEditorUserId: "qa-editor",
        },
      };
      else if (url.includes("/api/credits/balance")) body = {
        metered: true, plan: "PRO", balanceCredits: 38, monthlyAllotmentCredits: 60,
        postCostCredits: 0.5, editCostCredits: 4, accountStatus: "ACTIVE", currentCycleKey: "2026-10", lowBalance: false,
      };
      else if (url.endsWith("/edit-assets")) body = { assets: [{ id: "qa-clip", filename: "raw-clip.mp4", kind: "VIDEO", sizeBytes: 2_000_000, uploadedAt: "2026-10-20T12:00:00Z" }] };
      else if (url.includes("/edit-request")) body = { request: null };
      else if (url.includes("/api/posts/qa-reference-post")) body = post;
      else if (url.includes("/api/user/plan")) body = { isPro: true, plan: "PRO", softwareFeaturesAvailable: true, inspirationAvailable: true };
      if (init?.method && init.method !== "GET") throw new Error("Visual fixture refuses all writes");
      return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
  });
  return (
    <SessionProvider session={{ user: { id: "qa-creator", name: "Demo creator", email: "qa@example.invalid" }, expires: "2099-01-01T00:00:00Z" } as never}>
      <ToastProvider><SendClipsAccessProvider>
        <PlannerSlideout open onClose={() => {}} campaignId="qa-campaign" campaignName="Demo deal" campaignColor="#3b82f6"
          campaignAccounts={[{ id: "qa-account", platform: "INSTAGRAM", username: "demo_creator", boostedFacebookCrosspost: null, tokenExpiresAt: null }]}
          prefillDate="2026-10-23T18:00:00Z" existingPostId="qa-reference-post" onPostCreated={() => {}} onPostUpdated={() => {}} />
      </SendClipsAccessProvider></ToastProvider>
    </SessionProvider>
  );
}
