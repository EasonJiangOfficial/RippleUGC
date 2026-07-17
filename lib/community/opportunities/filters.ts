/**
 * lib/community/opportunities/filters.ts — translate the parsed niche/videoType/
 * kind/title filters into a Prisma `where` fragment, shared by the leader board
 * and the member browse (plan §3.2/§3.3, CR-13/CR-17).
 *
 * - `kind`      — exact enum match.
 * - `niche`     — `niches has <lower(value)>` (niches are stored lower-cased on
 *                 write, so the filter is lower-cased to match; GIN-backed).
 * - `videoType` — case-INSENSITIVE equals (free text fragments even normalized).
 * - `q`         — case-insensitive title `contains` (trgm-backed leading wildcard).
 *
 * Returns a fresh object; never mutates the input.
 */
export interface OpportunityFilters {
  kind?: "OPPORTUNITY" | "REFERRAL";
  niche?: string;
  videoType?: string;
  q?: string;
}

export function buildFilterWhere(
  f: OpportunityFilters,
): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  if (f.kind) where.kind = f.kind;
  if (f.niche) where.niches = { has: f.niche.trim().toLowerCase() };
  if (f.videoType) {
    where.videoType = { equals: f.videoType, mode: "insensitive" };
  }
  if (f.q) where.title = { contains: f.q, mode: "insensitive" };
  return where;
}
