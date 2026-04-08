"use client";

import { useState, useEffect, useCallback } from "react";

export interface UnmatchedVideo {
  id: string;
  platform: string;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  postedAt: string | null;
  hashStatus: "hashed" | "failed" | "pending";
}

interface UnmatchedVideosResponse {
  items: UnmatchedVideo[];
  total: number;
  page: number;
  limit: number;
}

interface UseUnmatchedVideosOptions {
  campaignId?: string;
}

interface UseUnmatchedVideosResult {
  items: UnmatchedVideo[];
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
}

export function useUnmatchedVideos(
  options: UseUnmatchedVideosOptions = {}
): UseUnmatchedVideosResult {
  const { campaignId } = options;

  const [items, setItems] = useState<UnmatchedVideo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fetchKey, setFetchKey] = useState(0);

  const refetch = useCallback(() => {
    setFetchKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function fetchUnmatched() {
      setIsLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams();
        if (campaignId) {
          params.set("campaignId", campaignId);
        }

        const query = params.toString();
        const url = `/api/unified-videos/unmatched${query ? `?${query}` : ""}`;

        const res = await fetch(url);

        if (!res.ok) {
          throw new Error(`Failed to fetch unmatched videos (${res.status})`);
        }

        const data: UnmatchedVideosResponse = await res.json();

        if (!cancelled) {
          setItems(data.items);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          const message =
            err instanceof Error ? err.message : "Unexpected error";
          setError(message);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    fetchUnmatched();

    return () => {
      cancelled = true;
    };
  }, [campaignId, fetchKey]);

  return { items, isLoading, error, refetch };
}
