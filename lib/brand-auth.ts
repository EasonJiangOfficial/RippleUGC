import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type TeamRole = "OWNER" | "MANAGER";

interface BrandSessionSuccess {
  userId: string;
  brandId: string;
  teamRole: TeamRole;
  error: null;
}

interface BrandSessionError {
  userId: null;
  brandId: null;
  teamRole: null;
  error: NextResponse;
}

type BrandSessionResult = BrandSessionSuccess | BrandSessionError;

interface BrandTeamMemberRow {
  brandId: string;
  role: string;
}

export async function requireBrandSession(): Promise<BrandSessionResult> {
  const session = await getServerSession(authOptions);

  if (!session?.user) {
    return {
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const user = session.user as { id?: string; role?: string };
  const userId = user.id;

  if (!userId) {
    return {
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  if (user.role === "BRAND") {
    return {
      userId,
      brandId: userId,
      teamRole: "OWNER",
      error: null,
    };
  }

  const teamMemberships = await prisma.$queryRaw<BrandTeamMemberRow[]>`
    SELECT "brandId", "role"
    FROM "BrandTeamMember"
    WHERE "userId" = ${userId}
    LIMIT 1
  `.catch(() => [] as BrandTeamMemberRow[]);

  if (teamMemberships.length > 0) {
    const membership = teamMemberships[0];
    return {
      userId,
      brandId: membership.brandId,
      teamRole: membership.role === "OWNER" ? "OWNER" : "MANAGER",
      error: null,
    };
  }

  return {
    userId: null,
    brandId: null,
    teamRole: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };
}

export async function requireBrandOwner(): Promise<BrandSessionResult> {
  const result = await requireBrandSession();

  if (result.error) {
    return result;
  }

  if (result.teamRole !== "OWNER") {
    return {
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json(
        { error: "Owner access required" },
        { status: 403 },
      ),
    };
  }

  return result;
}
