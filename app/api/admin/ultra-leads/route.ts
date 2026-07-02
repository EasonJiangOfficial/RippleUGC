/**
 * GET /api/admin/ultra-leads — list Ultra application leads (admin-only),
 * newest first, for the admin Leads view.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";

export async function GET() {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  const leads = await prisma.ultraLead.findMany({
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  return NextResponse.json({
    leads: leads.map((l) => ({
      id: l.id,
      email: l.email,
      monthlyRevenue: l.monthlyRevenue,
      deals: l.deals,
      videosPerDay: l.videosPerDay,
      qualified: l.qualified,
      createdAt: l.createdAt.toISOString(),
    })),
  });
}
