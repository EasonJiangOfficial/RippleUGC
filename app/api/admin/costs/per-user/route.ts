/**
 * GET /api/admin/costs/per-user?month=YYYY-MM — one row per (creator-class)
 * user's estimated monthly infra cost + revenue for the AdminCostsTab
 * usage-based subsection. See lib/admin/costs-per-user.ts for the aggregation
 * and docs at ~/.claude/handoff/briefs/2026-07-17-cost-dashboard-design.md.
 *
 * Auth: FRESH-DB adminRole check (re-queries User.adminRole after resolving
 * the session's userId), NOT the session-claim JWT check — matches the
 * pattern at app/api/admin/costs/route.ts so a just-revoked admin's still-
 * valid JWT can't read this. `Cache-Control: private, no-store` — this is
 * per-user financial data, never cached by a shared cache or the browser
 * bfcache. No PII in logs.
 */
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  getCostsPerUser,
  isValidMonthParam,
} from "@/lib/admin/costs-per-user";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

function currentMonthParam(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string })?.id;
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Fresh-DB check — never trust the session's cached adminRole claim (a
  // just-demoted admin's JWT can otherwise stay valid until it expires).
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { adminRole: true },
  });
  if (user?.adminRole !== "ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const monthParam = searchParams.get("month") ?? currentMonthParam();
  if (!isValidMonthParam(monthParam)) {
    return NextResponse.json({ error: "Invalid month — expected YYYY-MM" }, { status: 400 });
  }

  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(searchParams.get("limit") ?? DEFAULT_LIMIT) || DEFAULT_LIMIT),
  );

  const result = await getCostsPerUser({ month: monthParam, page, limit });

  // BigInt fields (storage bytes, usage quantities) were already converted to
  // decimal strings by the aggregator — NextResponse.json's JSON.stringify
  // never sees a raw BigInt, so it can never throw serializing this payload.
  const response = NextResponse.json(result);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
