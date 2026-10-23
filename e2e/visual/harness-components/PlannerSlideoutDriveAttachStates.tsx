"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx` — a blank
 * draft (zero targets, no video) where the creator attaches a video from
 * Google Drive and then schedules. Owner, 2026-10-22: *"after it's done
 * attaching the link clears and when I try to scheudle it asks me to attach a
 * drive link"*.
 *
 * `window.fetch` is stubbed: `/api/videos/from-drive` answers with a video,
 * the draft PATCH attaches it, and the finalize PATCH answers 200. Nothing
 * here reaches a real endpoint or a database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

const POST_ID = "harness-post-drive-attach";
const DRIVE_VIDEO = {
  id: "harness-drive-video-1",
  filename: "gym-routine-final.mp4",
  sizeBytes: "52428800",
  mimeType: "video/mp4",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFixturePost(videoAttached: boolean) {
  return {
    id: POST_ID,
    description: "Gym routine, week 3",
    script: null,
    hashtags: null,
    status: "SCHEDULED",
    rejectionReason: null,
    scheduledAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    warmupScheduled: false,
    videoId: videoAttached ? DRIVE_VIDEO.id : null,
    video: videoAttached ? DRIVE_VIDEO : null,
    videoUrl: null,
    campaign: { id: "camp-1", name: "Main Program", color: "#3b82f6" },
    creatorRequireApproval: false,
    targets: [],
    totalViews: 0,
    revenue: null,
    logs: [],
    reviewLink: { state: "NONE" as const, url: null, expiresAt: null },
  };
}

function installStubFetch() {
  let fixturePost = makeFixturePost(false);

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};

    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    if (url.includes("/api/videos/from-drive")) {
      await new Promise((r) => setTimeout(r, 300));
      return jsonResponse({ videoId: DRIVE_VIDEO.id, filename: DRIVE_VIDEO.filename });
    }
    if (url.includes(`/api/posts/${POST_ID}`)) {
      if (method === "PATCH") {
        if ("videoId" in body && !("postToAccountIds" in body)) {
          fixturePost = makeFixturePost(Boolean(body.videoId));
        }
        return jsonResponse({ ...fixturePost });
      }
      return jsonResponse(fixturePost);
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutDriveAttachStates() {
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
      {/* No ToastProvider of our own: AppLayout's sits OUTSIDE its z-10
          <main>, as in production. One mounted in here is trapped under the
          slideout's z-[101] and the success toast never shows. */}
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
    </SessionProvider>
  );
}
