"use client";

/**
 * Visual harness for the REAL `components/campaigns/ManualMatchPanel.tsx`
 * mounted exactly as the creator's UGC Deal page mounts it (inline, creator
 * lens), so what is screenshotted is the shipped row.
 *
 * One matched group holds a LIVE row (2 days old) beside a FROZEN row
 * (60 days old) under a 14-day window, so both states sit side by side.
 *
 * The panel drives itself entirely off `fetch`, so the stub is installed
 * DURING RENDER via `useState`'s once-only initializer (React runs a
 * parent's render body before any child effect). Nothing reaches a database.
 */
import { useState } from "react";
import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

const MATCHED = {
  items: [
    {
      id: "uv-1",
      label: null,
      videoId: null,
      createdAt: daysAgo(90),
      platformPosts: [
        {
          linkId: "lk-ig",
          platformPostId: "pp-ig",
          platform: "INSTAGRAM",
          username: "ripple.creator",
          caption: "Day in the life with the new kit",
          mediaUrl: null,
          viewCount: 128400,
          likeCount: 0,
          commentCount: 0,
          postedAt: daysAgo(2),
          manualOverride: false,
        },
        {
          linkId: "lk-tt",
          platformPostId: "pp-tt",
          platform: "TIKTOK",
          username: "ripple.creator",
          caption: "Day in the life with the new kit",
          mediaUrl: null,
          viewCount: 903221,
          likeCount: 0,
          commentCount: 0,
          postedAt: daysAgo(60),
          manualOverride: false,
        },
      ],
      aggregated: {
        totalViews: 1031621,
        totalLikes: 0,
        totalComments: 0,
        platformCount: 2,
        postCount: 2,
      },
    },
  ],
  total: 1,
  page: 1,
  limit: 50,
};

const UNMATCHED = {
  items: [
    {
      id: "up-ig",
      platform: "INSTAGRAM",
      username: "ripple.creator",
      caption: "Behind the scenes",
      mediaUrl: null,
      viewCount: 4210,
      likeCount: 0,
      commentCount: 0,
      postedAt: daysAgo(3),
      hashStatus: "hashed",
    },
    {
      id: "up-tt",
      platform: "TIKTOK",
      username: "ripple.creator",
      caption: "Unboxing, part two",
      mediaUrl: null,
      viewCount: 55120,
      likeCount: 0,
      commentCount: 0,
      postedAt: daysAgo(45),
      hashStatus: "hashed",
    },
    // YouTube and Facebook fill the other two platform columns, so the
    // unmatched builder is screenshotted with all four columns populated —
    // the state that broke at phone width.
    {
      id: "up-yt",
      platform: "YOUTUBE",
      username: "ripple.creator",
      caption: "Full review: three weeks with the kit",
      mediaUrl: null,
      viewCount: 210340,
      likeCount: 0,
      commentCount: 0,
      postedAt: daysAgo(70),
      hashStatus: "hashed",
    },
    {
      id: "up-fb",
      platform: "FACEBOOK",
      username: "ripple.creator",
      caption: "Shared to the community page",
      mediaUrl: null,
      viewCount: 8890,
      likeCount: 0,
      commentCount: 0,
      postedAt: daysAgo(5),
      hashStatus: "hashed",
    },
  ],
  total: 4,
  page: 1,
  limit: 100,
};

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const json = (body: unknown) =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => body,
        text: async () => JSON.stringify(body),
      }) as unknown as Response;

    if (url.startsWith("/api/unified-videos/unmatched")) return json(UNMATCHED);
    if (url.startsWith("/api/unified-videos?")) return json(MATCHED);
    return json({});
  }) as typeof fetch;
}

export function ViewsFrozenRows() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  return (
    <ManualMatchPanel
      open
      variant="inline"
      payoutAttributionLens="creator"
      endpoints={creatorMatchPanelEndpoints("harness-deal")}
      viewFreezeDays={14}
      creatorIrrelevantUrl={(postId) => `/api/posts/${postId}/irrelevant`}
      onClose={() => {}}
      onMatched={() => {}}
      onChanged={() => {}}
    />
  );
}
