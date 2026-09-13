"use client";

/**
 * Visual harness for task #129 — the REAL `components/posts/PostCalendar.tsx`
 * showing the targetless-row display fix in the month view's "selected day"
 * panel (the one surface in this component that renders the raw status
 * badge). Imported, not copied. Nothing here reaches a database.
 */
import { useState } from "react";
import { PostCalendar } from "@/components/posts/PostCalendar";
import { CALENDAR_POSTS } from "@/e2e/visual/fixtures/post-calendar-targetless-status";

function boostedPosts() {
  const requested = new Date(Date.now() + 60 * 60_000).toISOString();
  const returned = new Date(Date.now() + 75 * 60_000).toISOString();
  return [
    {
      id: "visual-boosted", description: "LongUnbrokenBoostedCalendarTitle".repeat(12),
      status: "SCHEDULED", premiumRail: true, scheduledAt: requested,
      video: { id: "visual-boosted-video", filename: "boosted.mp4" }, campaignId: "visual-campaign",
      targets: [
        { id: "visual-ig", remoteScheduledFor: returned, providerStatus: "assigned", igFacebookCrosspost: true, connectedAccount: { platform: "INSTAGRAM", username: "fixture.creator" } },
        { id: "visual-tt", remoteScheduledFor: new Date(Date.now() + 90 * 60_000).toISOString(), providerStatus: "queued", connectedAccount: { platform: "TIKTOK", username: "fixture.creator" } },
      ],
    },
    {
      id: "visual-native", description: "Normal posting: drag remains available", status: "SCHEDULED", premiumRail: false, scheduledAt: requested,
      video: { id: "visual-native-video", filename: "normal.mp4" }, campaignId: "visual-campaign",
      targets: [{ id: "visual-native-ig", connectedAccount: { platform: "INSTAGRAM", username: "native.creator" } }],
    },
  ];
}

function installStubFetch() {
  const boosted = new URLSearchParams(window.location.search).get("case") === "boosted";
  const posts = boosted ? boostedPosts() : CALENDAR_POSTS;
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
    if (url.includes("/api/posts")) return json(posts);
    return json({});
  }) as typeof fetch;
}

export function PostCalendarTargetlessStatus() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <div className="p-4">
      <PostCalendar />
    </div>
  );
}
