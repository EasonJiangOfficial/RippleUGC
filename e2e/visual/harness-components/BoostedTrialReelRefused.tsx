"use client";
/**
 * Boosted trial reel refusals (Swello note, 2026-10-18) on the REAL post-detail
 * page (`app/posts/[id]/page.tsx`), stubbed transport. The `[id]` segment picks
 * the state; the log lines are the exact sentences the server writes:
 *   harness-refused-not-eligible  refused at authorization (authorization.ts):
 *                                 no credits were taken, so no credits claim
 *   harness-refused-daily-cap     refused by the posting partner (dispatcher.ts):
 *                                 its share came back
 *   harness-confirm-daily-cap     a warning the creator confirms, and the forced
 *                                 send comes back REFUSED (confirmation-service.ts)
 * The Snapchat sibling still goes in every state.
 */
import { useState } from "react";
import PostDetailPage from "@/app/posts/[id]/page";
import { swelloRefusalCopy, swelloRefusalCopyNoCredits } from "@/lib/swello/refusal-copy";

const IG = { platform: "INSTAGRAM", username: "kentinvests" };
const SC = { platform: "SNAPCHAT", username: "kenthustles" };
const ACCEPTED_SC = { id: "t-sc", status: "SCHEDULED", publishedAt: null, platformPostId: null, connectedAccount: SC, metrics: null, submissionStatus: "ACCEPTED", remoteScheduledFor: "2077-08-20T15:12:00.000Z" };
const REFUSED_IG = { id: "t-ig", status: "FAILED", publishedAt: null, platformPostId: null, connectedAccount: IG, metrics: null, swelloTrialReel: true, igFacebookCrosspost: true };
const CONFIRM_IG = { id: "t-ig", status: "SCHEDULED", publishedAt: null, platformPostId: null, connectedAccount: IG, metrics: null, swelloTrialReel: true, submissionStatus: "CONFIRMATION_REQUIRED", confirmationWarningCodes: ["posts_too_close"], confirmationAction: { operationId: "op-ig", expectedVersion: 3 } };

const log = (id: string, level: string, message: string, at: string) => ({ id, level, message, createdAt: at });
const SENT = log("l1", "INFO", "Sent to the posting partner.", "2026-10-19T09:00:00.000Z");
const MESSAGES: Record<string, string> = {
  "harness-refused-not-eligible": `Boosted posting: ${swelloRefusalCopyNoCredits("TRIAL_REEL_NOT_ELIGIBLE")}`,
  "harness-refused-daily-cap": `Boosted posting: the posting partner refused this post for one account. ${swelloRefusalCopy("TRIAL_REEL_DAILY_CAP")}`,
  "harness-confirm-daily-cap": `Boosted posting: the posting partner refused this post for one account. ${swelloRefusalCopy("TRIAL_REEL_DAILY_CAP")}`,
};

function payload(id: string, refused: boolean) {
  return {
    id, publishTransport: "SWELLO", premiumRail: true,
    description: "Three things I wish I knew before my night routine", script: null, hashtags: null, firstComment: null,
    status: "SCHEDULED", rejectionReason: null, scheduledAt: "2077-08-20T15:00:00.000Z", createdAt: "2026-10-19T08:55:00.000Z",
    video: { id: "v1", filename: "night-routine-take-3.mp4", storagePath: "harness/night-routine-take-3.mp4", mimeType: "video/mp4", sizeBytes: "104857600" },
    campaign: { id: "c1", name: "Sleep Gummies", color: "#3b82f6", paymentPerVideo: null, viewBonuses: null },
    targets: refused ? [REFUSED_IG, ACCEPTED_SC] : [CONFIRM_IG, ACCEPTED_SC],
    logs: refused ? [log("l2", "WARN", MESSAGES[id], "2026-10-19T09:00:04.000Z"), SENT] : [SENT],
    engagementSessions: [], totalViews: 0, revenue: null, videoUrl: null, transcript: null, transcribedAt: null,
  };
}

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function installStubFetch(id: string) {
  let refused = id !== "harness-confirm-daily-cap";
  (window as unknown as { EventSource: unknown }).EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/swello/confirm") && init?.method === "POST") { refused = true; return json({ status: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" }); }
    if (url.endsWith(`/api/posts/${id}`)) return json(payload(id, refused));
    return json({});
  }) as typeof fetch;
}

export function BoostedTrialReelRefused() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(window.location.pathname.split("/").pop() ?? "");
    return null;
  });
  return <PostDetailPage />;
}
