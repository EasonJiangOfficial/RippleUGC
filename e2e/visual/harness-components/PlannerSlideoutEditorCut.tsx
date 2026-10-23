"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx`: a planner
 * row with NO targets (so the create form renders) whose editor delivered the
 * finished cut. The capture presses "Use this video" and frames the Final
 * video box, which must then hold the cut instead of an empty dropzone.
 *
 * `window.fetch` is stubbed; the accept PATCH flips the fixture to accepted so
 * the refetch reads what the server would. Nothing reaches a real endpoint.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-editor-cut";
const CUT = { id: "harness-cut-1", filename: "eason-higgsfield.mp4" };

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

/** `?state=scheduled`: a post WITH targets (the existing-post branch) whose
 * cut is already accepted, so the slideout's own player plays it. */
function isScheduled(): boolean {
  return typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("state") === "scheduled";
}

// A real local mp4 so the players have a frame and a size.
const LOCAL_MP4 = "/landing/devices/phone-screen.mp4";

function fixture(acceptedNow: boolean) {
  const scheduled = isScheduled();
  const accepted = acceptedNow || scheduled;
  return {
    id: POST_ID,
    description: "Higgsfield in 30 seconds",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: isScheduled() ? new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString() : null,
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    creativePhase: "EDITED",
    videoId: accepted ? CUT.id : null,
    video: accepted
      ? { id: CUT.id, filename: CUT.filename, sizeBytes: "1048576", mimeType: "video/mp4" }
      : null,
    videoUrl: scheduled ? LOCAL_MP4 : null,
    editedVideo: CUT,
    editedVideoUrl: scheduled ? LOCAL_MP4 : null,
    campaign: { id: "camp-1", name: "Main Program", color: "#3b82f6", brandId: null },
    creatorRequireApproval: false,
    // Empty -> the create form (blank-draft mode), the branch the bug lived in.
    targets: scheduled
      ? [
          {
            id: "t-1",
            status: "SCHEDULED",
            publishedAt: null,
            viewCount: null,
            platformPostId: null,
            connectedAccount: { id: "acct-1", platform: "INSTAGRAM", username: "harness_creator" },
            metrics: null,
          },
        ]
      : [],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
  };
}

function installStubFetch() {
  let accepted = false;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    if (url.endsWith(`/api/posts/${POST_ID}/deliveries`)) return jsonResponse({ deliveries: [] });
    if (url.endsWith(`/api/posts/${POST_ID}/edit-request`)) return jsonResponse({ request: null });
    if (url.endsWith(`/api/posts/${POST_ID}`) && method === "PATCH") {
      accepted = true;
      return jsonResponse({});
    }
    if (url.endsWith(`/api/posts/${POST_ID}`)) return jsonResponse(fixture(accepted));
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutEditorCut() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const session = {
    user: { id: "harness-creator", name: "Harness Creator", email: "harness-creator@example.invalid" },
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
            campaignName="Main Program"
            campaignColor="#3b82f6"
            campaignAccounts={[
              {
                id: "acct-1",
                platform: "INSTAGRAM",
                username: "harness_creator",
                boostedFacebookCrosspost: null,
                tokenExpiresAt: null,
              },
            ]}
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
