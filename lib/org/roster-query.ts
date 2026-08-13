/**
 * Shared Prisma query-shape fragments for the two org roster reads
 * (`app/api/brand/creators/route.ts` and `app/api/community/creators/route.ts`).
 * Extracted out of the route modules — a `route.ts` may only export HTTP verb
 * handlers + segment config (Next's generated `.next/dev/types` type-guard
 * enforces this; see `app/__tests__/page-module-export-surface.test.ts`) — so
 * these live here and are imported back into both routes and
 * `app/api/__tests__/roster-query-shapes.test.ts`, which validates them
 * against the real generated Prisma client.
 */
import {
  TRACKER_MEMBERSHIP_SELECT,
  TRACKER_PHASE_INCLUDE,
} from "@/lib/org/tracker";

/**
 * The membership `include` for the BRAND roster read: the creator basics + the
 * marketplace About/canonical-slug inputs, the org-assigned status relation,
 * and the org progress-tracker phase relation — all riding ONE query (no N+1).
 * `BrandMembership.portfolioUrl` comes back free: `include` returns every
 * scalar column of the model. Exported so a query-shape test can validate it
 * against the REAL generated Prisma client (an `include` accepts relations
 * only; a scalar key here throws PrismaClientValidationError at runtime, which
 * tsc + fully-mocked route tests both miss). The tracker uses the RELATION-only
 * include fragment — the tracker* scalar columns come back automatically with
 * `include`, so trackerFieldsFromRow still receives them.
 */
export const BRAND_ROSTER_MEMBERSHIP_INCLUDE = {
  creator: {
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      // About + canonical marketplace link inputs — the SAME fields the
      // community roster reads, on the SAME membership read (no extra query).
      creatorHeadline: true,
      creatorBio: true,
      marketplaceSlug: true,
      role: true,
      marketplaceHidden: true,
    },
  },
  // Org-assigned member status — same membership read (no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker phase relation — same membership read (no N+1);
  // the tracker* scalar columns come free with `include`.
  ...TRACKER_PHASE_INCLUDE,
} as const;

/**
 * The membership `select` for the COMMUNITY roster read: the join date,
 * portfolio URL, the org-assigned status relation, and the tracker columns +
 * phase relation — all riding ONE query (no N+1). Uses `select` (NOT
 * `include`), so the scalar tracker columns are named explicitly. Exported so
 * a query-shape test can validate it against the REAL generated Prisma client
 * (mirror-check that this side stays correct).
 *
 * `joinedAt` is here because the shared canonical RANKING breaks ties on it
 * (lib/org/creator-sort.ts). Without it this roster's equal-views/equal-videos
 * members fell back to input order and could rank differently from the brand
 * table given identical data.
 */
export const COMMUNITY_ROSTER_MEMBERSHIP_SELECT = {
  creatorId: true,
  joinedAt: true,
  portfolioUrl: true,
  // Org-assigned member status — included in the SAME membership read
  // (no extra query, no N+1).
  status: { select: { id: true, label: true, color: true } },
  // Org progress-tracker fields — ride the SAME membership read too.
  ...TRACKER_MEMBERSHIP_SELECT,
} as const;
