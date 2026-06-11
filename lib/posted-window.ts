/**
 * Optional postedAt window (`?start=ISO&end=ISO`) for the brand video and
 * matching list routes — the plumbing that lets the payments-page creator
 * roster scope the shared matching/videos panel to ONE pay cycle.
 *
 * Boundary semantics MIRROR the pay-cycle contract in
 * lib/pay-cycle-service.ts (`publishedAt: { gte: periodStart, lt: periodEnd }`):
 * the start bound is INCLUSIVE (gte) and the end bound is EXCLUSIVE (lt), so
 * a post at exactly `periodEnd` belongs only to the NEXT cycle — never to
 * both. Diverging here would make the windowed breakdown disagree with the
 * canonical cycle entries on boundary posts.
 *
 * Parsing is STRICT: an unparseable date is a 400-worthy error, never
 * silently ignored — ignoring it would fail open and widen a cycle-scoped
 * list to the creator's whole history (same philosophy as the unmatched
 * route's platform filter).
 */

/** A Prisma-ready `postedAt` filter (inclusive start, exclusive end). */
export interface PostedAtWindow {
  gte?: Date;
  lt?: Date;
}

export type PostedWindowResult =
  | { ok: true; window: PostedAtWindow | null }
  | { ok: false; error: string };

/**
 * Parse the optional `start` / `end` query params into a postedAt filter.
 * Absent params → `window: null` (no filtering — full back-compat for every
 * existing caller). Either bound may be supplied alone.
 */
export function parsePostedWindow(
  searchParams: URLSearchParams,
): PostedWindowResult {
  const rawStart = searchParams.get("start");
  const rawEnd = searchParams.get("end");

  let gte: Date | undefined;
  let lt: Date | undefined;

  if (rawStart !== null) {
    const parsed = new Date(rawStart);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "Invalid start date" };
    }
    gte = parsed;
  }

  if (rawEnd !== null) {
    const parsed = new Date(rawEnd);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "Invalid end date" };
    }
    lt = parsed;
  }

  if (gte === undefined && lt === undefined) {
    return { ok: true, window: null };
  }

  if (gte !== undefined && lt !== undefined && lt.getTime() <= gte.getTime()) {
    return { ok: false, error: "end must be after start" };
  }

  return {
    ok: true,
    window: {
      ...(gte !== undefined ? { gte } : {}),
      ...(lt !== undefined ? { lt } : {}),
    },
  };
}
