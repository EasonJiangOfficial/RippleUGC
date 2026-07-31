"use client";

/**
 * Visual harness for the REVIEW OUTCOME on the REAL `app/posts/[id]/page.tsx`.
 *
 * THIS IS THE SCREEN IN THE OWNER'S SCREENSHOT (2026-07-30): a REJECTED post
 * whose reviewer feedback appeared nowhere, with no way to re-upload the video
 * and no way to send it back. The feedback WAS rendering — as a
 * `BrandFeedbackCard` ~700 lines down, beneath the metrics, the platform cards
 * and the view-tracking panel, i.e. below anything he would scroll to. So the
 * capture that matters is the TOP of the page, which is what these states show.
 *
 * The real page is imported, never copied, and rendered under a matching `[id]`
 * dynamic segment so its own `useParams()` resolves the fixture id (same
 * mechanism as PostDetailTargetlessStatus). Only `window.fetch` is stubbed, so
 * nothing here reaches an endpoint or the (production) database — in particular
 * the resubmit PATCH is stubbed, so a capture can never move a real post.
 *
 *   ?state=denied       denial + amber feedback + re-upload + resubmit
 *   ?state=accepted     a RECORDED public-link approval + the reviewer's note
 *   ?state=no-decision  an ordinary SCHEDULED post — the panel renders NOTHING
 *                       (the #1173 case, and the majority of rows)
 */
import { useState } from "react";
import PostDetailPage from "@/app/posts/[id]/page";

export const HARNESS_POST_ID = "harness-post-review-outcome";

const NOTE =
  "Love the energy, but the hook takes too long — cut straight to the product " +
  "at 0:02 and drop the intro card. Everything after that is great.";

function payload(state: string) {
  const denied = state === "denied";
  const decided = state !== "no-decision";
  return {
    id: HARNESS_POST_ID,
    // The owner's row had no caption; "No caption" is what the page renders.
    description: "",
    script: null,
    hashtags: null,
    firstComment: null,
    status: denied ? "REJECTED" : "SCHEDULED",
    // On a denial both columns hold the same string; on an approval only
    // `reviewFeedback` can (the approve path nulls `rejectionReason`).
    rejectionReason: denied ? NOTE : null,
    reviewFeedback: decided ? NOTE : null,
    reviewDecidedVia: decided ? "PUBLIC_LINK" : null,
    reviewDecidedAt: decided ? "2026-07-30T09:00:00.000Z" : null,
    approvalDecision: null,
    isBrandSponsored: false,
    scheduledAt: "2026-07-30T09:00:00.000Z",
    createdAt: "2026-07-30T06:00:00.000Z",
    // The owner's file, verbatim from the screenshot.
    video: {
      id: "v1",
      filename: "IMG_0110.MOV",
      storagePath: "harness/IMG_0110.MOV",
      mimeType: "video/quicktime",
      sizeBytes: "48234496",
    },
    campaign: {
      id: "camp-1",
      name: "Ripple",
      color: "#6366f1",
      paymentPerVideo: null,
      viewBonuses: null,
      brandId: null,
    },
    // An APPROVED/SCHEDULED post needs a real target, or the page's separate
    // task-#129 "Incomplete" pill fires (a targetless SCHEDULED row can never
    // publish) and the capture would show "Accepted" beside "Incomplete" — a
    // fixture artefact, not this feature's behaviour. A DENIED post is not
    // going anywhere, so that pill does not apply to it.
    targets: denied
      ? []
      : [
          {
            id: "target-1",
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
    logs: [],
    engagementSessions: [],
    totalViews: 0,
    revenue: null,
    videoUrl: null,
    transcript: null,
    transcribedAt: null,
  };
}

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

function installStubFetch(state: string) {
  const post = payload(state) as Record<string, unknown>;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : String((input as Request).url ?? input);
    if (url.includes(`/api/posts/${HARNESS_POST_ID}`)) {
      // The resubmit PATCH is applied to the in-memory fixture and echoed back,
      // so CLICKING it in a capture produces the real post-resubmit render.
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (body.status === "SCHEDULED") {
          post.status = "PENDING_APPROVAL";
          post.rejectionReason = null;
          post.reviewFeedback = null;
          post.reviewDecidedVia = null;
          post.reviewDecidedAt = null;
        }
      }
      return jsonResponse(post);
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function PostDetailReviewOutcome({ state }: { state: string }) {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(state);
    return null;
  });

  return <PostDetailPage />;
}
