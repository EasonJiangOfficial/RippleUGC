import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { normalizeHiddenMemberBlocks } from "@/lib/org/member-blocks";

/**
 * Community settings API.
 *
 * Scoped to a community org's name + branding ONLY (no payout/posting/program
 * settings, no brandSlug). Guarded by `requireCommunityLeader()` which asserts
 * the acting org is `orgType === "COMMUNITY"` (a plain role-BRAND check, as used
 * by /api/brand/settings, is NOT sufficient — a non-community brand would pass).
 * `communityId` resolves to the community org's `User.id`.
 *
 * Logo upload/delete stays on /api/brand/logo (already role-BRAND gated; a
 * community org passes) — no dedicated community logo route needed.
 */

const communityFields = {
  id: true,
  name: true,
  email: true,
  brandName: true,
  brandLogo: true,
  brandWebsite: true,
  brandColors: true,
  showDashboardAlerts: true,
  showNotificationBell: true,
  roadmapEnabled: true,
  alertsEnabled: true,
  // Opportunities MASTER toggle (Settings → Features) — COMMUNITY-only. There
  // is deliberately NO counterpart on /api/brand/settings: opportunitiesEnabled
  // is a community concept, so the brand route must never read or persist it
  // (codex round-2 finding 17). See prisma/schema.prisma User.opportunitiesEnabled.
  opportunitiesEnabled: true,
  // To-Dos + Weekly Goals MASTER toggle (Settings → Features, owner
  // 2026-08-09) — org-wide, covers the LEADER creator-detail tabs as well as
  // the member surfaces, and 404s every org-scoped to-do/weekly-goal route when
  // off. Defaults ON. Present on BOTH settings routes (unlike
  // opportunitiesEnabled): the owner asked for it on the brand side too. See
  // prisma/schema.prisma User.todosAndWeeklyGoalsEnabled,
  // lib/org/todos-weekly-goals.ts.
  todosAndWeeklyGoalsEnabled: true,
  // Member-dashboard visibility toggles (Settings → Features) — see
  // prisma/schema.prisma User.showMemberDashboardRoadmap/showMemberDashboardTodos.
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  // Hideable sidebar items (Settings → Sidebar Items, leader-UX item 3) — see
  // prisma/schema.prisma User.hiddenNavItems, lib/org/hideable-nav-items.ts.
  hiddenNavItems: true,
  // Whether MEMBERS may see community-WIDE analytics on /community-view (owner
  // toggle; enforced in the members-view route). See prisma/schema.prisma
  // User.showMemberCommunityAnalytics.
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
  // Per-block member visibility (Settings → Member blocks, owner 2026-08-08) —
  // the stable block keys a manager switched OFF for members. See
  // prisma/schema.prisma User.hiddenMemberBlocks, lib/org/member-blocks.ts.
  hiddenMemberBlocks: true,
  // Editor-applications opt-in (Settings → Team) — present on BOTH settings
  // routes (like todosAndWeeklyGoalsEnabled), unlike opportunitiesEnabled.
  // See prisma/schema.prisma User.openToEditorApplications,
  // lib/editor/org-applications.ts.
  openToEditorApplications: true,
  // Seated-editor outside-work switch (Team page). Default true.
  // See prisma/schema.prisma User.editorsMayWorkOutside.
  editorsMayWorkOutside: true,
} as const;

const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color");

const patchSchema = z.object({
  brandName: z.string().min(1).max(200).optional(),
  name: z.string().min(1).max(100).optional(),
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
  // Opportunities MASTER toggle — COMMUNITY-only (this route only). Disabling
  // it removes the leader nav entry AND puts the whole Opportunities feature
  // out of effect (member routes 404, the member tab is dropped). Owner-only,
  // like roadmapEnabled/alertsEnabled (gate below). The brand settings route
  // intentionally omits this field (codex round-2 finding 17).
  opportunitiesEnabled: z.boolean().optional(),
  // To-Dos + Weekly Goals MASTER toggle. Like roadmapEnabled/alertsEnabled and
  // UNLIKE showMemberDashboardTodos (a dashboard-declutter preference that
  // takes nothing out of effect), switching this off puts the whole combined
  // feature out of effect: both leader tabs go, both member tabs go, and every
  // org-scoped to-do/weekly-goal route 404s. Owner-only (gate below).
  todosAndWeeklyGoalsEnabled: z.boolean().optional(),
  // Member-dashboard visibility toggles (Settings → Features): hide the
  // Roadmap tab and/or the combined To-dos + Weekly-goals tabs on MEMBER
  // dashboards. UNLIKE roadmapEnabled/alertsEnabled/opportunitiesEnabled,
  // these do NOT take any feature out of effect — the underlying
  // roadmap/to-dos/weekly-goals stay fully functional everywhere else. Still
  // owner-only (gate below) — an org-wide dashboard-declutter decision.
  // See prisma/schema.prisma User.showMemberDashboardRoadmap/showMemberDashboardTodos.
  showMemberDashboardRoadmap: z.boolean().optional(),
  showMemberDashboardTodos: z.boolean().optional(),
  // Hideable sidebar items (Settings → Sidebar Items): visibility-only —
  // never gates the underlying page, unlike the master toggles above. Owner-
  // only (gate below), same as roadmapEnabled/alertsEnabled/
  // opportunitiesEnabled/showMemberDashboard* — an org-wide nav decision. The
  // hard guard against hiding dashboard/creators/settings lives in the
  // CLIENT-side filter (components/layout/Sidebar.tsx
  // filterOrgNavByFeatureFlags's HIDEABLE_NAV_KEYS allowlist), not here.
  hiddenNavItems: z.array(z.string().max(80)).max(200).optional(),
  // Community-wide analytics visibility for members (owner-only, gate below).
  // Like the member-dashboard toggles, this hides a surface without taking any
  // feature out of effect. See prisma/schema.prisma User.showMemberCommunityAnalytics.
  showMemberCommunityAnalytics: z.boolean().optional(),
  // Org-level editor exclusivity — owner/manager settable, read only at the
  // editor CLAIM/ASSIGN doors. See prisma/schema.prisma User.editorsExclusive.
  editorsExclusive: z.boolean().optional(),
  // Whether editors may ASK to join this org. Opt-in only; accepting one is what
  // mints the seat, and that is gated separately on a true owner/manager
  // (/api/org/editor-applications). See lib/editor/org-applications.ts.
  openToEditorApplications: z.boolean().optional(),
  // Per-block member visibility (Settings → Member blocks). Owner-only (gate
  // below). Accepted as loose strings then NORMALIZED through the shared
  // allowlist before persisting (see normalizeHiddenMemberBlocks) — unlike
  // hiddenNavItems, whose allowlist lives client-side, this one is a PRIVACY
  // setting, so only keys the shared list knows about are ever written.
  hiddenMemberBlocks: z.array(z.string().max(50)).max(50).optional(),
  // Editor-applications opt-in (Settings → Team): when true this org appears
  // at GET /api/editor/orgs, the browsable directory an editor uses to apply
  // to join (lib/editor/org-applications.ts). Default false — opt-IN, unlike
  // marketplaceHidden's opt-out convention. Owner-only (gate below), like
  // roadmapEnabled/alertsEnabled/opportunitiesEnabled — an org-wide decision
  // to expose the org to unsolicited applications.
  openToEditorApplications: z.boolean().optional(),
  // Seated-editor outside-work switch. Default true. Owner-only (gate below).
  editorsMayWorkOutside: z.boolean().optional(),
  brandColors: z
    .object({
      primary: hexColor,
      secondary: hexColor,
      // Optional page background. null = use the default theme background.
      // Text/cards auto-adjust for contrast (BrandThemeInjector).
      background: hexColor.nullable().optional(),
    })
    .optional(),
});

/**
 * GET /api/community/settings
 * Return the current community org's profile + branding settings.
 */
export async function GET() {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;

  const profile = await prisma.user.findUnique({
    where: { id: communityId },
    select: communityFields,
  });

  if (!profile) {
    return NextResponse.json({ error: "Community not found" }, { status: 404 });
  }

  return NextResponse.json(profile);
}

/**
 * PATCH /api/community/settings
 * Update the current community org's name + branding.
 */
export async function PATCH(req: NextRequest) {
  const { communityId, teamRole, error } = await requireCommunityLeader();
  if (error) return error;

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

  // Master feature toggles (Settings → Features) are OWNER-only, unlike every
  // other field on this route (name/branding/visibility stay leader-wide —
  // owner OR manager — per requireCommunityLeader()'s existing contract; do
  // NOT widen this check to those fields). Mirrors the brand route's
  // owner-only PATCH gate (requireBrandOwner, app/api/brand/settings/route.ts)
  // for these two fields specifically, since a non-owner MANAGER pulling
  // Roadmap/Alerts out of effect for the whole org is an org-wide,
  // irreversible-in-the-moment decision the brand side already restricts to
  // the owner.
  if (
    (parsed.data.roadmapEnabled !== undefined ||
      parsed.data.alertsEnabled !== undefined ||
      parsed.data.opportunitiesEnabled !== undefined ||
      parsed.data.todosAndWeeklyGoalsEnabled !== undefined ||
      parsed.data.showMemberDashboardRoadmap !== undefined ||
      parsed.data.showMemberDashboardTodos !== undefined ||
      parsed.data.hiddenNavItems !== undefined ||
      parsed.data.showMemberCommunityAnalytics !== undefined ||
      parsed.data.hiddenMemberBlocks !== undefined ||
      parsed.data.openToEditorApplications !== undefined ||
      parsed.data.editorsMayWorkOutside !== undefined) &&
    teamRole !== "OWNER"
  ) {
    return NextResponse.json(
      { error: "Owner access required" },
      { status: 403 },
    );
  }

  const { brandColors, hiddenMemberBlocks, ...rest } = parsed.data;

  const data: Record<string, unknown> = { ...rest };
  if (brandColors !== undefined) {
    data.brandColors = brandColors;
  }
  if (hiddenMemberBlocks !== undefined) {
    data.hiddenMemberBlocks = normalizeHiddenMemberBlocks(hiddenMemberBlocks);
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { error: "No fields to update" },
      { status: 400 },
    );
  }

  const updated = await prisma.user.update({
    where: { id: communityId },
    data,
    select: communityFields,
  });

  return NextResponse.json(updated);
}
