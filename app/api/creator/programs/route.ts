/**
 * GET /api/creator/programs
 *
 * The signed-in creator's program memberships — every brand/community org
 * they belong to (BrandMembership → the org's User row) — powers the
 * Sidebar's per-program collapsible nav group (creator program dropdown,
 * leader-UX item 5, generalized from the "Creator Catalyst" ask). Returns
 * `{ programs: [] }` for a creator with no memberships (fail-silent empty,
 * mirrors getCreatorTodoSummariesForMember).
 *
 * Auth via the SAME impersonation-aware resolver
 * (lib/community/acting-user.ts) the creator-todos summary route uses —
 * admin "Log in as" is handled transparently there (requireSession already
 * resolves to the act-as target). The one case this route refuses on its own:
 * a live read-only "View as" session (impersonating: true). That surface
 * shows a LEADER browsing as one of their members; the Sidebar's own
 * `impersonating` branch never mounts CreatorProgramNav for it, and this is
 * the server-side backstop — an empty list, never a DB read, so no program
 * membership data is ever served through that path.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community/acting-user";

export interface CreatorProgramRow {
  id: string;
  name: string;
  orgType: string | null;
  roadmapEnabled: boolean;
  opportunitiesEnabled: boolean;
}

export async function GET() {
  const acting = await resolveActingUserId();
  if (acting.error) return acting.error;

  if (acting.impersonating) {
    return NextResponse.json({ programs: [] });
  }

  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: acting.actingUserId },
    select: {
      brand: {
        select: {
          id: true,
          name: true,
          brandName: true,
          orgType: true,
          roadmapEnabled: true,
          opportunitiesEnabled: true,
        },
      },
    },
  });

  const programs: CreatorProgramRow[] = memberships.map((m) => ({
    id: m.brand.id,
    name: m.brand.brandName ?? m.brand.name ?? "Untitled program",
    orgType: m.brand.orgType,
    roadmapEnabled: m.brand.roadmapEnabled,
    opportunitiesEnabled: m.brand.opportunitiesEnabled,
  }));

  return NextResponse.json({ programs });
}
