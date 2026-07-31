/**
 * GET /api/admin/ultra/applications — Ultra application queue + VA capacity.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";
import {
  computeVaCapacityRemaining,
  countAssignmentsByVa,
} from "@/lib/ultra/capacity";
import { VA_MAX_CREATORS, VA_ROLE } from "@/lib/va/auth";

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  const [applications, assignments, vaMembers, managedCreators, brands] = await Promise.all([
    prisma.ultraApplication.findMany({
      orderBy: [{ status: "asc" }, { appliedAt: "asc" }],
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            plan: true,
            role: true,
            brandId: true,
          },
        },
      },
    }),
    prisma.vaAssignment.findMany({ select: { vaUserId: true } }),
    prisma.brandTeamMember.findMany({
      where: { role: VA_ROLE },
      select: { userId: true },
    }),
    // MEMBERSHIP: this list feeds the brand-reassign picker, and
    // PATCH /api/admin/ultra/creators/[id]/brand accepts ROSTERED creators only
    // — the two must agree or the picker offers rows the action 404s. Spec Q17
    // deleted the plan tier this filtered on; see lib/va/managed-creator.ts.
    prisma.user.findMany({
      where: { ...MANAGED_CREATOR_WHERE, role: "CREATOR" },
      select: {
        id: true,
        email: true,
        name: true,
        brandId: true,
        assignedBrand: { select: { id: true, brandName: true, email: true } },
      },
      orderBy: { email: "asc" },
    }),
    prisma.user.findMany({
      where: { role: "BRAND", orgType: "BRAND" },
      select: { id: true, email: true, brandName: true },
      orderBy: { brandName: "asc" },
    }),
  ]);

  const countsByVa = countAssignmentsByVa(assignments);
  const vaUserIds = [...new Set(vaMembers.map((m) => m.userId))];

  // Per-VA configurable caps — a VA whose cap was raised/lowered contributes
  // their OWN remaining slots (VAs without a profile fall back to the default).
  const profiles = await prisma.vaProfile.findMany({
    where: { vaUserId: { in: vaUserIds } },
    select: { vaUserId: true, maxCreators: true },
  });
  const maxByVa = new Map(profiles.map((p) => [p.vaUserId, p.maxCreators]));
  const capacityRemaining = computeVaCapacityRemaining(
    vaUserIds,
    countsByVa,
    VA_MAX_CREATORS,
    maxByVa,
  );

  return NextResponse.json({
    applications: applications.map((a) => ({
      id: a.id,
      userId: a.userId,
      status: a.status,
      notes: a.notes,
      appliedAt: a.appliedAt.toISOString(),
      reviewedAt: a.reviewedAt?.toISOString() ?? null,
      user: a.user,
    })),
    capacityRemaining,
    maxPerVa: VA_MAX_CREATORS,
    managedCreators,
    brands,
  });
}
