"use client";

import { useEffect, useState } from "react";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import type { WorkspaceOverviewTile } from "./types";

export interface WorkspaceCompactOverviewProps {
  endpoint: string;
  buildTiles: (data: unknown) => WorkspaceOverviewTile[];
}

export function WorkspaceCompactOverview({
  endpoint,
  buildTiles,
}: WorkspaceCompactOverviewProps) {
  const [tiles, setTiles] = useState<WorkspaceOverviewTile[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch(endpoint)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return;
        if (data) setTiles(buildTiles(data));
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [endpoint, buildTiles]);

  if (!loading && tiles.length === 0) return null;

  return (
    <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />
  );
}
