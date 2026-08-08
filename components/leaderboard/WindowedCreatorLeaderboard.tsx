"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CreatorLeaderboard,
  type CreatorLeaderboardEntry,
} from "@/components/leaderboard/CreatorLeaderboard";
import type { OverviewPeriod } from "@/lib/brand/overview-period";
import {
  overviewPeriodLabel,
  withOverviewPeriod,
} from "@/lib/brand/overview-period";

interface WindowedCreatorLeaderboardProps {
  /** Baked all-time roster for first paint. */
  initialEntries: ReadonlyArray<CreatorLeaderboardEntry>;
  /** Windowed dashboard-leaderboard endpoint. */
  endpoint: string;
  /** Overview selector period. */
  period?: OverviewPeriod;
  title?: string;
  /** PRIMARY card/row click — the creator/member detail page. */
  onSelect?: (creatorId: string) => void;
  /** SECONDARY explicit "View as" action per card/row (read-only session). */
  onViewAs?: (creatorId: string) => void;
  showAllCreatorsView?: boolean;
}

export function WindowedCreatorLeaderboard({
  initialEntries,
  endpoint,
  period,
  title,
  onSelect,
  onViewAs,
  showAllCreatorsView,
}: WindowedCreatorLeaderboardProps) {
  const [entries, setEntries] =
    useState<ReadonlyArray<CreatorLeaderboardEntry>>(initialEntries);
  const [isLoading, setIsLoading] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    setEntries(initialEntries);
  }, [initialEntries]);

  const fetchLeaderboard = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetch(withOverviewPeriod(endpoint, period));
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json = (await res.json()) as CreatorLeaderboardEntry[];
      if (reqId !== requestIdRef.current) return;
      setEntries(json);
    } catch {
      // Keep the seeded/current leaderboard on screen; the Overview band owns
      // visible range-fetch errors.
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [endpoint, period]);

  useEffect(() => {
    void fetchLeaderboard();
  }, [fetchLeaderboard]);

  const resolvedTitle =
    title ??
    (period && period.range !== "all"
      ? `Leaderboard - ${overviewPeriodLabel(period)}`
      : undefined);

  return (
    <CreatorLeaderboard
      entries={entries}
      title={resolvedTitle}
      isLoading={isLoading && entries.length === 0}
      onSelect={onSelect}
      onViewAs={onViewAs}
      showAllCreatorsView={showAllCreatorsView}
    />
  );
}
