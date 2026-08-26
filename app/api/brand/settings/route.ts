import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession, requireBrandOwner } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { normalizeHiddenMemberBlocks } from "@/lib/org/member-blocks";

const brandFields = {
  id: true,
  name: true,
  email: true,
  brandName: true,
  brandLogo: true,
  brandWebsite: true,
  brandColors: true,
  brandSlug: true,
  showDashboardAlerts: true,
  showNotificationBell: true,
  roadmapEnabled: true,
  alertsEnabled: true,
  // To-Dos + Weekly Goals MASTER toggle (Settings → Features, owner
  // 2026-08-09: "you can remove it from community and brand side too"). Unlike
  // opportunitiesEnabled — which is deliberately COMMUNITY-only — this one is
  // mirrored here on purpose: the brand leader's creator-detail page mounts the
  // SAME member-ops card, so the toggle has to exist on both sides. See
  // prisma/schema.prisma User.todosAndWeeklyGoalsEnabled.
  todosAndWeeklyGoalsEnabled: true,
  // Member-dashboard visibility toggles (Settings → Features) — see
  // prisma/schema.prisma User.showMemberDashboardRoadmap/showMemberDashboardTodos.
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  // Hideable sidebar items (Settings → Sidebar Items, leader-UX item 3) — see
  // prisma/schema.prisma User.hiddenNavItems, lib/org/hideable-nav-items.ts.
  hiddenNavItems: true,
  // Community-wide analytics visibility for members (org-level flag). Brand has
  // no member-analytics surface today, so it is inert here — mirrored for parity
  // with the sibling toggles. See prisma/schema.prisma User.showMemberCommunityAnalytics.
  showMemberCommunityAnalytics: true,
  // Org-level editor exclusivity (Settings → Team). When on, this org's editors
  // may not take on NEW work outside it; work already in flight still finishes
  // and is paid. See prisma/schema.prisma User.editorsExclusive and
  // lib/editor/exclusivity.ts (the claim/assign doors are the only readers).
  editorsExclusive: true,
  // Whether editors may ASK to join this org (Settings → Team), the pull twin of
  // the push-only shareable invite link. `false` for every org on deploy day and
  // that is today's behaviour exactly: nothing is listed to an editor and no
  // application can be created until an org opts in. See
  // prisma/schema.prisma User.openToEditorApplications and
  // lib/editor/org-applications.ts.
  openToEditorApplications: true,
  // Per-block member visibility (Settings → Member blocks, owner 2026-08-08).
  // Mirrored on the brand route so the ONE settings card works on both sides;
  // see the card's docblock for what a BRAND manager is actually controlling.
  // prisma/schema.prisma User.hiddenMemberBlocks, lib/org/member-blocks.ts.
  hiddenMemberBlocks: true,
  // Editor-applications opt-in (Settings → Team) — see
  // prisma/schema.prisma User.openToEditorApplications,
  // lib/editor/org-applications.ts.
  openToEditorApplications: true,
  // Seated-editor outside-work switch (Team page). Default true.
  // See prisma/schema.prisma User.editorsMayWorkOutside.
  editorsMayWorkOutside: true,
} as const;

const patchSchema = z.object({
  brandName: z.string().min(1).max(200).optional(),
  brandLogo: z.string().url().max(2048).optional(),
  brandWebsite: z.string().url().max(2048).optional(),
  // Visibility toggles (Settings → Visibility): hide the dashboard alerts
  // strip and/or the global notification bell for this org's sessions. See
  // prisma/schema.prisma User.showDashboardAlerts/showNotificationBell.
  showDashboardAlerts: z.boolean().optional(),
  showNotificationBell: z.boolean().optional(),
  // Master feature toggles (Settings → Features): disabling either removes
  // the nav item AND puts the feature out of effect (not just hidden UI).
  // See prisma/schema.prisma User.roadmapEnabled/alertsEnabled.
  roadmapEnabled: z.boolean().optional(),
  alertsEnabled: z.boolean().optional(),
  // To-Dos + Weekly Goals MASTER toggle — puts the combined feature out of
  // effect (both leader tabs, both member tabs, every org-scoped route 404s).
  // The whole route is already OWNER-only (requireBrandOwner below).
  todosAndWeeklyGoalsEnabled: z.boolean().optional(),
  // Member-dashboard visibility toggles (Settings → Features) — see
  // prisma/schema.prisma User.showMemberDashboardRoadmap/showMemberDashboardTodos.
  // The whole route is already OWNER-only (requireBrandOwner below), so no
  // extra per-field gate is needed here (unlike the community route, which
  // is leader-wide except for these master/visibility toggles).
  showMemberDashboardRoadmap: z.boolean().optional(),
  showMemberDashboardTodos: z.boolean().optional(),
  // Hideable sidebar items (Settings → Sidebar Items): visibility-only —
  // never gates the underlying page, unlike the master toggles above. The
  // hard guard against hiding dashboard/creators/settings lives in the
  // CLIENT-side filter (components/layout/Sidebar.tsx
  // filterOrgNavByFeatureFlags's HIDEABLE_NAV_KEYS allowlist), not here —
  // this route is already owner-only for the whole PATCH (requireBrandOwner
  // below), same as roadmapEnabled/alertsEnabled.
  hiddenNavItems: z.array(z.string().max(80)).max(200).optional(),
  // Community-wide analytics visibility for members (owner-only via the route's
  // requireBrandOwner gate). See prisma/schema.prisma User.showMemberCommunityAnalytics.
  showMemberCommunityAnalytics: z.boolean().optional(),
  // Org-level editor exclusivity — owner/manager settable, read only at the
  // editor CLAIM/ASSIGN doors. See prisma/schema.prisma User.editorsExclusive.
  editorsExclusive: z.boolean().optional(),
  // Whether editors may ASK to join this org. Opt-in only; accepting one is what
  // mints the seat, and that is gated separately on a true owner/manager
  // (/api/org/editor-applications). See lib/editor/org-applications.ts.
  openToEditorApplications: z.boolean().optional(),
  // Per-block member visibility (Settings → Member blocks). The whole route is
  // already OWNER-only (requireBrandOwner below). Normalized through the shared
  // allowlist before persisting — this is a privacy setting, so only known keys
  // are ever written. See lib/org/member-blocks.ts.
  hiddenMemberBlocks: z.array(z.string().max(50)).max(50).optional(),
  // Editor-applications opt-in (Settings → Team): when true this org appears
  // at GET /api/editor/orgs, the browsable directory an editor uses to apply
  // to join (lib/editor/org-applications.ts). Default false — opt-IN, unlike
  // marketplaceHidden's opt-out convention. The whole route is already
  // OWNER-only (requireBrandOwner below), matching the master toggles above.
  openToEditorApplications: z.boolean().optional(),
  // Seated-editor outside-work switch. Default true — existing orgs stay
  // permissive. Owner-only via requireBrandOwner on this whole PATCH.
  editorsMayWorkOutside: z.boolean().optional(),
  brandColors: z
    .object({
      primary: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color"),
      secondary: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color"),
      // Optional page background for the brand portal. null = use the default
      // theme background. Text/cards auto-adjust for contrast (BrandThemeInjector).
      background: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
        .nullable()
        .optional(),
    })
    .optional(),
  name: z.string().min(1).max(100).optional(),
  brandSlug: z
    .string()
    .min(3, "Slug must be at least 3 characters")
    .max(30, "Slug must be at most 30 characters")
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Slug must be lowercase alphanumeric with hyphens only",
    )
    .optional(),
});

/**
 * GET /api/brand/settings
 * Return the brand org's profile settings.
 *
 * READ — any team member (owner OR manager) of the brand may read. The
 * profile is loaded from the resolved `brandId` (the brand ORG row), never
 * the caller's own userId: a team member's personal row is not the brand.
 */
export async function GET() {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  const user = await prisma.user.findUnique({
    where: { id: brand.brandId },
    select: brandFields,
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  return NextResponse.json(user);
}

/**
 * PATCH /api/brand/settings
 * Update the brand org's profile settings.
 *
 * MUTATE — OWNER-ONLY: these fields ARE the brand's identity (name, slug,
 * logo URL, colors, website). Team managers operate the program day-to-day
 * but must not be able to rename or re-skin the org, so this gates on the
 * resolved teamRole via requireBrandOwner (managers → 403).
 */
export async function PATCH(req: NextRequest) {
  const brand = await requireBrandOwner();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const existing = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true },
  });

  if (!existing) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { brandColors, brandSlug, hiddenMemberBlocks, ...rest } = parsed.data;

  const data: Record<string, unknown> = { ...rest };
  if (brandColors !== undefined) {
    data.brandColors = brandColors;
  }
  if (hiddenMemberBlocks !== undefined) {
    data.hiddenMemberBlocks = normalizeHiddenMemberBlocks(hiddenMemberBlocks);
  }

  if (brandSlug !== undefined) {
    const slugTaken = await prisma.user.findFirst({
      where: { brandSlug, id: { not: brandId } },
      select: { id: true },
    });
    if (slugTaken) {
      return NextResponse.json(
        { error: "This slug is already taken" },
        { status: 409 },
      );
    }
    data.brandSlug = brandSlug;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { error: "No fields to update" },
      { status: 400 },
    );
  }

  const updated = await prisma.user.update({
    where: { id: brandId },
    data,
    select: brandFields,
  });

  return NextResponse.json(updated);
}
