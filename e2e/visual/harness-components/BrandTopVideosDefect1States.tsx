"use client";

/**
 * Visual harness for the REAL `app/brand/dashboard/BrandTopVideosSection.tsx`
 * — imported, not copied. Verifies the defect-1 fix (Grok PR #1156-#1160
 * review): the creator-detail pages used to pass a fresh `[]` LITERAL as
 * `initialVideos` on every render, which the card's identity-keyed
 * seed-reconcile effect misread as a genuine new parent payload on every
 * unrelated re-render — silently blanking the already-loaded grid with
 * nothing left to trigger a refetch. The fix is a shared, stable
 * `EMPTY_TOP_VIDEOS` reference (exported by the section module).
 *
 * This harness renders the REAL component with that stable reference and
 * exposes a "Simulate parent re-render" button that bumps state entirely
 * UNRELATED to `initialVideos` — i.e. it re-renders this parent (and
 * therefore BrandTopVideos) the exact same "unrelated re-render" shape the
 * bug depended on, without ever changing which `initialVideos` reference is
 * passed down. The capture script drives this button and screenshots the
 * result: the grid must still show its loaded videos afterward.
 *
 * `fetchTopVideos` is a fixed in-memory stub — this never reaches a real
 * endpoint or the (production) database.
 */
import { useState } from "react";
import {
  BrandTopVideos,
  EMPTY_TOP_VIDEOS,
  type FetchTopVideos,
} from "@/app/brand/dashboard/BrandTopVideosSection";
import type { TopVideo } from "@/lib/community/dashboard-types";

const FIXTURE_VIDEOS: TopVideo[] = [
  {
    postId: "post-1",
    platformPostId: "ig-1",
    platform: "INSTAGRAM",
    thumbnailUrl: null,
    permalinkUrl: null,
    caption: "Morning routine that changed everything",
    views: 128000,
    likes: 4200,
    comments: 310,
    creatorId: "creator-1",
    creatorName: "Casey Creator",
    username: "casey",
    creatorEmail: "casey@example.com",
    postedAt: "2026-07-01T00:00:00.000Z",
  },
  {
    postId: "post-2",
    platformPostId: "tt-2",
    platform: "TIKTOK",
    thumbnailUrl: null,
    permalinkUrl: null,
    caption: "Unboxing the new gear",
    views: 84000,
    likes: 2100,
    comments: 95,
    creatorId: "creator-1",
    creatorName: "Casey Creator",
    username: "casey",
    creatorEmail: "casey@example.com",
    postedAt: "2026-06-20T00:00:00.000Z",
  },
];

const fetchTopVideos: FetchTopVideos = async () => ({
  videos: FIXTURE_VIDEOS,
  nextOffset: null,
  total: FIXTURE_VIDEOS.length,
  range: "all",
});

export function BrandTopVideosDefect1States() {
  // Harness-owned, deliberately UNRELATED to `initialVideos` — bumping it
  // re-renders this parent (and therefore the card below) without ever
  // changing which `initialVideos` reference is passed down. This is the
  // "silent, unrelated parent re-render" shape the defect lived in.
  const [rerenderTick, setRerenderTick] = useState(0);

  return (
    <div className="max-w-xl mx-auto p-4">
      <button
        type="button"
        data-testid="simulate-rerender"
        onClick={() => setRerenderTick((t) => t + 1)}
        className="mb-4 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-sm font-medium"
      >
        Simulate parent re-render ({rerenderTick})
      </button>
      <BrandTopVideos
        key="tv-harness"
        initialVideos={EMPTY_TOP_VIDEOS}
        fetchTopVideos={fetchTopVideos}
        scopeLabel="from this creator"
      />
    </div>
  );
}
