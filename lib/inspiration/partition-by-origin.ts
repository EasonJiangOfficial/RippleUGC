/** InspirationSource.origin — MANUAL vs auto-synced CAMPAIGN rows (#190). */
export type InspirationOrigin = "MANUAL" | "CAMPAIGN";

export interface OriginTaggedSource {
  id: string;
  origin?: InspirationOrigin | null;
}

/** True for manually-added rows; omitted origin → CAMPAIGN (never clutters manual list). */
export function isManualInspirationOrigin(
  origin: InspirationOrigin | null | undefined,
): boolean {
  return origin === "MANUAL";
}

export function partitionInspirationSourcesByOrigin<T extends OriginTaggedSource>(
  sources: readonly T[],
): { manual: T[]; campaign: T[] } {
  const manual: T[] = [];
  const campaign: T[] = [];
  for (const s of sources) {
    if (isManualInspirationOrigin(s.origin)) manual.push(s);
    else campaign.push(s);
  }
  return { manual, campaign };
}

export function visibleAccountSlice<T>(
  items: readonly T[],
  showAll: boolean,
  limit: number,
): T[] {
  if (showAll || items.length <= limit) return [...items];
  return items.slice(0, limit);
}

export function hiddenAccountCount(total: number, limit: number): number {
  return Math.max(0, total - limit);
}
