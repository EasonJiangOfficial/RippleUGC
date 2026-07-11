/**
 * GET /api/admin/ultra/revision-stats — admin "Revision iterations" rollup
 * (owner directive 2026-07-10: "iterations per brand should be tracked";
 * amended same day — Ultra is Ripple's own creator offer, not brand-exclusive,
 * so the rollup ALSO groups by creator, including null-brandId events).
 *
 * Admin-only (requireAdmin). All grouping/exclusion logic lives in
 * lib/ultra/revision-stats.ts (pure, prisma-free); this route only runs the
 * query, resolves display names, and shapes the response.
 *
 * Response: { byBrand: RevisionRollupRow[], byCreator: RevisionRollupRow[] }.
 * Both exclude CREATOR-source events (a creator's own self-revision must never
 * inflate a brand's or a creator's iteration count) — see
 * lib/ultra/revision-stats.ts's single source-filter for why.
 *
 * NO BACKFILL: counts start at the PostRevisionEvent table's deploy date (see
 * migration 20260710200000_post_revision_events) — an empty result is a valid,
 * friendly empty state, not an error.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  buildByBrandRollup,
  buildByCreatorRollup,
  type RevisionEventRow,
} from "@/lib/ultra/revision-stats";

export async function GET(): Promise<NextResponse> {
  const { error } = await requireAdmin();
  if (error) return error;

  const events = await prisma.postRevisionEvent.findMany({
    where: { source: { in: ["VA_BRAND", "BRAND_DIRECT"] } },
    select: {
      brandId: true,
      scheduledPostId: true,
      createdAt: true,
      scheduledPost: { select: { userId: true } },
    },
  });

  if (events.length === 0) {
    return NextResponse.json({ byBrand: [], byCreator: [] });
  }

  const rows: RevisionEventRow[] = events.map((e) => ({
    source: "VA_BRAND", // already filtered to brand-driven sources above
    brandId: e.brandId,
    creatorUserId: e.scheduledPost.userId,
    scheduledPostId: e.scheduledPostId,
    createdAt: e.createdAt,
  }));

  const brandIds = Array.from(new Set(rows.map((r) => r.brandId).filter((v): v is string => v != null)));
  const creatorIds = Array.from(new Set(rows.map((r) => r.creatorUserId)));

  const [brandUsers, creatorUsers] = await Promise.all([
    brandIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: brandIds } },
          select: { id: true, brandName: true, name: true, email: true },
        })
      : Promise.resolve([]),
    prisma.user.findMany({
      where: { id: { in: creatorIds } },
      select: { id: true, name: true, email: true },
    }),
  ]);

  const brandNames = new Map(
    brandUsers.map((u) => [u.id, u.brandName ?? u.name ?? u.email ?? "Unknown brand"]),
  );
  const creatorNames = new Map(
    creatorUsers.map((u) => [u.id, u.name ?? u.email ?? "Unknown creator"]),
  );

  return NextResponse.json({
    byBrand: buildByBrandRollup(rows, brandNames),
    byCreator: buildByCreatorRollup(rows, creatorNames),
  });
}
