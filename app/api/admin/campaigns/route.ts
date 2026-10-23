/**
 * GET  /api/admin/campaigns — admin campaign management list
 *   Returns two groups:
 *     masters:   brand master campaigns (userId == brandId) with brand info,
 *                niche, joinable flag, replica/creator counts
 *     ungrouped: creator-made MANUAL campaigns (brandId == null) with owner
 *                info — the raw material for the fuzzy-merge "Group campaigns"
 *                flow (Phase 1b)
 * POST /api/admin/campaigns — create a MASTER campaign under a brand org
 *   { brandId, name, description?, color?, nicheId?, isJoinable? }
 *
 * Admin-only (requireAdmin). Plan: docs/plans/admin-campaigns-and-join.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireAdminAny } from "@/lib/admin-auth";
import type { AdminGrant } from "@/lib/admin/surfaces";

/**
 * SHARED READ — the UGC Deals tab, the Inspiration tab and the Boosted
 * Accounts tab all list campaigns. ANY-of, so holding one of the three is
 * enough to read. Creating a master campaign is NOT shared: that is
 * `page:campaigns` alone, below.
 */
const CAMPAIGN_LIST_GRANTS: readonly AdminGrant[] = [
  "page:campaigns",
  "page:inspiration-content",
  "page:boosted-accounts",
];

const createSchema = z
  .object({
    // Optional: most real-world brands aren't on Ripple — a master can be
    // STANDALONE (owned by the creating admin, brandId null).
    brandId: z.string().min(1).nullable().optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().max(2000).nullable().optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
      .optional(),
    nicheId: z.string().min(1).nullable().optional(),
    isJoinable: z.boolean().optional(),
  })
  .strict();

export async function GET() {
  const auth = await requireAdminAny(CAMPAIGN_LIST_GRANTS);
  if (auth.error) return auth.error;

  const [brandLinked, ungrouped, brands] = await Promise.all([
    // ALL brand-linked rows at id-level (tiny select, no take: a cap here
    // could push a master out of the window once a brand accrues enough
    // newer replicas, hiding it from the admin list entirely). Master rows
    // live on the brand org itself (userId == brandId) — Prisma can't
    // compare two columns, so we split in JS.
    prisma.campaign.findMany({
      // Brand-linked rows AND standalone masters (isMaster, brandId null).
      where: {
        OR: [
          { brandId: { not: null } },
          { isMaster: true },
          // Standalone replicas keep brandId null; they link via masterCampaignId.
          { masterCampaignId: { not: null } },
        ],
        archivedAt: null,
      },
      select: {
        id: true,
        userId: true,
        brandId: true,
        name: true,
        masterCampaignId: true,
        isMaster: true,
      },
    }),
    // Creator-made manual campaigns — group candidates.
    prisma.campaign.findMany({
      // Groupable = truly loose manual campaigns: no brand, not a master, and
      // NOT already re-pointed into a standalone group (masterCampaignId null).
      where: { brandId: null, archivedAt: null, isMaster: false, masterCampaignId: null },
      select: {
        id: true,
        name: true,
        color: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true } },
        // Display surface (admin ungrouped-campaigns table's "accounts"
        // column) — exclude soft-disconnected rows so the count matches
        // what the creator's own campaign page shows. Mirrors the
        // `disconnectedAt: null` filter in app/api/accounts/route.ts.
        _count: {
          select: {
            scheduledPosts: true,
            connectedAccounts: { where: { disconnectedAt: null } },
          },
        },
      },
      orderBy: { name: "asc" },
      take: 1000,
    }),
    // Brand orgs for the create-form's brand select (community orgs are
    // metrics-only and can't own campaigns).
    prisma.user.findMany({
      where: { role: "BRAND", orgType: { not: "COMMUNITY" } },
      select: { id: true, brandName: true, name: true, email: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);

  const masterIdRows = brandLinked.filter(
    (c) => c.isMaster || (c.brandId !== null && c.userId === c.brandId),
  );
  const masterIds = new Set(masterIdRows.map((m) => m.id));
  const replicasByMaster = new Map<string, number>();
  for (const c of brandLinked) {
    if (masterIds.has(c.id)) continue; // never count a master as its own replica
    // Exact master link first — but only when it points at a LIVE master (a
    // stale link to an archived/replaced master must fall through to the
    // name match so the replacement master's count isn't stuck at 0).
    const linked =
      c.masterCampaignId && masterIds.has(c.masterCampaignId)
        ? c.masterCampaignId
        : undefined;
    const key =
      linked ??
      masterIdRows.find((m) => m.brandId === c.brandId && m.name === c.name)?.id;
    if (key) replicasByMaster.set(key, (replicasByMaster.get(key) ?? 0) + 1);
  }

  // Full details only for the (few) master rows.
  const masterRows = await prisma.campaign.findMany({
    where: { id: { in: [...masterIds] } },
    select: {
      id: true,
      brandId: true,
      name: true,
      description: true,
      color: true,
      logo: true,
      isJoinable: true,
      createdAt: true,
      niche: { select: { id: true, name: true } },
      brand: {
        select: { id: true, brandName: true, name: true, email: true, orgType: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({
    masters: masterRows
      // Communities are metrics-only orgs — their auto-created "UGC Program"
      // rows must never show as brand campaigns (owner report 2026-07-01).
      .filter((m) => m.brand?.orgType !== "COMMUNITY")
      .map((m) => ({
      id: m.id,
      brandId: m.brandId,
      brandLabel: m.brand
        ? m.brand.brandName || m.brand.name || m.brand.email
        : "Standalone",
      orgType: m.brand?.orgType ?? "NONE",
      name: m.name,
      description: m.description,
      color: m.color,
      logo: m.logo,
      isJoinable: m.isJoinable,
      niche: m.niche,
      creatorCount: replicasByMaster.get(m.id) ?? 0,
      createdAt: m.createdAt.toISOString(),
    })),
    ungrouped: ungrouped.map((c) => ({
      id: c.id,
      name: c.name,
      color: c.color,
      owner: { id: c.user.id, label: c.user.name || c.user.email },
      posts: c._count.scheduledPosts,
      accounts: c._count.connectedAccounts,
      createdAt: c.createdAt.toISOString(),
    })),
    brands: brands.map((b) => ({
      id: b.id,
      label: b.brandName || b.name || b.email,
    })),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const { brandId, name, description, color, nicheId, isJoinable } = parsed.data;

  // With a brand: the master hangs off the BRAND org (legacy shape). Without:
  // a STANDALONE master owned by the creating admin — brands mostly aren't on
  // Ripple, so the attachment is optional.
  if (brandId) {
    const brand = await prisma.user.findFirst({
      where: { id: brandId, role: "BRAND" },
      select: { id: true, orgType: true },
    });
    if (!brand) {
      return NextResponse.json({ error: "Brand org not found" }, { status: 404 });
    }
    if (brand.orgType === "COMMUNITY") {
      return NextResponse.json(
        { error: "Community orgs can't own UGC deals." },
        { status: 400 },
      );
    }
  }

  if (nicheId) {
    const niche = await prisma.niche.findUnique({ where: { id: nicheId }, select: { id: true } });
    if (!niche) return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  const ownerId = brandId ?? auth.userId!;

  // Active-name uniqueness per owner (mirrors the partial unique index).
  const dup = await prisma.campaign.findFirst({
    where: { userId: ownerId, name, archivedAt: null },
    select: { id: true },
  });
  if (dup) {
    return NextResponse.json(
      { error: "There is already an active UGC deal with that name." },
      { status: 409 },
    );
  }

  const created = await prisma.campaign.create({
    data: {
      userId: ownerId, // brand org for branded masters; the admin for standalone
      brandId: brandId ?? null,
      isMaster: true,
      name,
      description: description ?? null,
      color: color ?? "#6366f1",
      nicheId: nicheId ?? null,
      isJoinable: isJoinable ?? false,
    },
    select: { id: true },
  });

  return NextResponse.json({ id: created.id }, { status: 201 });
}
