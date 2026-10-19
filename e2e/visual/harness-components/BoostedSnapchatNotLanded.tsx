"use client";
/**
 * A Snapchat post that never landed, and the admin "Refund Snapchat credits"
 * control (owner 2026-10-19: "if the post doesnt land on snaphcat refund the
 * credits to the person"), on the REAL post-detail page (`app/posts/[id]/page.tsx`)
 * with stubbed transport. The `[id]` segment picks the state:
 *   harness-not-landed      the creator's view: Snapchat FAILED with Ripple's
 *                           sentence (status-sync.ts not-landed settlement)
 *   harness-admin-limited   an admin (View-as) on a post Swello reports posted
 *                           on Snapchat but Snapchat hides: the refund control;
 *                           the "-after" capture clicks it
 *   harness-not-landed-uncharged  the same, on an exempt post that held no
 *                           credits: the plain sentence, no "credits are back"
 *   harness-admin-queued    an admin on a Snapchat target not posted yet: no
 *                           refund control (it may still go out; the stale rule
 *                           refunds it if it never does)
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import PostDetailPage from "@/app/posts/[id]/page";
import { SWELLO_REFUSAL_COPY } from "@/lib/swello/refusal-copy";

const SNAPCHAT_NOT_LANDED_COPY = SWELLO_REFUSAL_COPY.SNAPCHAT_NOT_LANDED;
const PLAIN_COPY = "Snapchat didn't post this one.";

const IG = { platform: "INSTAGRAM", username: "kentinvests" };
const TT = { platform: "TIKTOK", username: "kentinvests" };
const SC = { platform: "SNAPCHAT", username: "kenthustles" };
const POSTED_AT = "2026-10-18T15:04:00.000Z";
const published = (id: string, account: typeof IG) => ({ id, status: "PUBLISHED", publishedAt: POSTED_AT, platformPostId: null, connectedAccount: account, metrics: null, providerStatus: "posted", providerPermalink: null, remoteScheduledFor: "2026-10-18T15:00:00.000Z" });
const log = (id: string, level: string, message: string, at: string) => ({ id, level, message, createdAt: at });

function payload(id: string, refunded: boolean) {
  const uncharged = id === "harness-not-landed-uncharged";
  const notLanded = id === "harness-not-landed" || uncharged;
  const queued = id === "harness-admin-queued";
  const snap = notLanded
    ? { id: "t-sc", status: "FAILED", publishedAt: null, platformPostId: null, connectedAccount: SC, metrics: null, providerStatus: null, providerNote: uncharged ? PLAIN_COPY : SNAPCHAT_NOT_LANDED_COPY, shareRefunded: !uncharged, remoteScheduledFor: "2026-10-18T15:00:00.000Z" }
    : queued
    ? { id: "t-sc", status: "SCHEDULED", publishedAt: null, platformPostId: null, connectedAccount: SC, metrics: null, providerStatus: "queued", providerNote: null, shareRefunded: false, remoteScheduledFor: "2026-10-18T15:00:00.000Z" }
    : { ...published("t-sc", SC), providerNote: null, shareRefunded: refunded };
  return {
    id, publishTransport: "SWELLO", premiumRail: true,
    description: "Three things I wish I knew before my night routine", script: null, hashtags: null, firstComment: null,
    status: notLanded ? "PARTIALLY_PUBLISHED" : queued ? "SCHEDULED" : "PUBLISHED", rejectionReason: null, scheduledAt: "2026-10-18T15:00:00.000Z", createdAt: "2026-10-17T08:55:00.000Z",
    video: { id: "v1", filename: "night-routine-take-3.mp4", storagePath: "harness/night-routine-take-3.mp4", mimeType: "video/mp4", sizeBytes: "104857600" },
    campaign: { id: "c1", name: "Krea", color: "#3b82f6", paymentPerVideo: null, viewBonuses: null },
    targets: [published("t-ig", IG), published("t-tt", TT), snap],
    logs: [
      ...(notLanded ? [log("l3", "INFO", "Boosted posting: @kenthustles on Snapchat was taken off the posting partner's schedule, so it will not go out late.", "2026-10-19T15:10:01.000Z"), log("l2", "INFO", uncharged ? "Snapchat didn't post this one. Nothing was charged for it." : SNAPCHAT_NOT_LANDED_COPY, "2026-10-19T15:10:00.000Z")] : []),
      ...(refunded ? [log("l4", "INFO", "Boosted posting: Ripple support (Eason) returned the 0.5 credits for @kenthustles on Snapchat.", "2026-10-19T16:00:00.000Z")] : []),
      log("l1", "INFO", "Sent to the posting partner.", "2026-10-17T09:00:00.000Z"),
    ],
    engagementSessions: [], totalViews: 0, revenue: null, videoUrl: null, transcript: null, transcribedAt: null,
  };
}

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

function installStubFetch(id: string, session: unknown) {
  let refunded = false;
  (window as unknown as { EventSource: unknown }).EventSource = class { close() {} addEventListener() {} removeEventListener() {} };
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    if (url.includes("/api/auth/session")) return json(session);
    if (url.includes("/snapchat-refund") && init?.method === "POST") { refunded = true; return json({ status: "REFUNDED", credits: 0.5 }); }
    if (url.endsWith(`/api/posts/${id}`)) return json(payload(id, refunded));
    return json({});
  }) as typeof fetch;
}

export function BoostedSnapchatNotLanded() {
  const [id] = useState(() => typeof window === "undefined" ? "" : window.location.pathname.split("/").pop() ?? "");
  const admin = id === "harness-admin-limited" || id === "harness-admin-queued";
  const [session] = useState(() => ({ user: { id: admin ? "harness-admin" : "harness-creator", name: admin ? "Eason" : "Kent", email: "harness@example.invalid", adminRole: admin ? "ADMIN" : "USER" }, expires: "2099-01-01T00:00:00.000Z" }));
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(id, session);
    return null;
  });
  return <SessionProvider session={session as never}><PostDetailPage /></SessionProvider>;
}
