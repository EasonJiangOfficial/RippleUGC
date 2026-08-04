"use client";

import { WorkspacePersonStatsBand } from "./WorkspacePersonStatsBand";
import type { WorkspaceOverviewTile } from "./types";

export interface WorkspaceCompactOverviewProps {
  endpoint: string;
  buildTiles: (data: unknown) => WorkspaceOverviewTile[];
}

/**
 * Compact overview band — `WorkspacePersonStatsBand` with no fallback tiles.
 *
 * This file used to carry its own byte-for-byte copy of that component's
 * fetch → buildTiles → hide-when-empty effect. It was never a different
 * component, only a different prop name (`endpoint` vs `statsEndpoint`), so
 * the copy is gone and the name is now a one-line alias.
 *
 * ponytail: kept as an alias rather than deleted outright because its two
 * callers (`app/editor/overall`, `app/va/overall`) belong to other redesign
 * units and renaming one prop across them mid-wave is a merge conflict for no
 * user-visible gain. Delete this file and switch those two imports whenever
 * either page is next touched.
 */
export function WorkspaceCompactOverview({
  endpoint,
  buildTiles,
}: WorkspaceCompactOverviewProps) {
  return (
    <WorkspacePersonStatsBand statsEndpoint={endpoint} buildTiles={buildTiles} />
  );
}
