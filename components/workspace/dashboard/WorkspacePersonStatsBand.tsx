"use client";

import { useEffect, useState } from "react";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import type { WorkspaceOverviewTile } from "./types";

export interface WorkspacePersonStatsBandProps {
  statsEndpoint: string;
  buildTiles: (data: unknown) => WorkspaceOverviewTile[];
  fallbackTiles?: WorkspaceOverviewTile[];
}

/** Stable identity for the default — `fallbackTiles` is an effect dependency,
 *  so an inline `= []` would be a NEW array every render and re-fire the fetch
 *  on every state update. */
const NO_FALLBACK: WorkspaceOverviewTile[] = [];

export function WorkspacePersonStatsBand({
  statsEndpoint,
  buildTiles,
  fallbackTiles = NO_FALLBACK,
}: WorkspacePersonStatsBandProps) {
  const [tiles, setTiles] = useState<WorkspaceOverviewTile[]>(fallbackTiles);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetch(statsEndpoint)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active) return;
        if (data) {
          setTiles(buildTiles(data));
        } else if (fallbackTiles.length > 0) {
          setTiles(fallbackTiles);
        }
      })
      .catch(() => {
        if (active && fallbackTiles.length > 0) setTiles(fallbackTiles);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [statsEndpoint, buildTiles, fallbackTiles]);

  if (!loading && tiles.length === 0) return null;

  return (
    <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />
  );
}
