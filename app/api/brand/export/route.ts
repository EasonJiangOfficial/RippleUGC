import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { neutralizeCsvFormula } from "@/lib/finances/earnings-report";

export function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  // Only string cells can carry attacker/user text (names, emails) — the
  // formula-injection guard only applies to those; numeric cells (view
  // counts, money amounts) are computed and a leading "-" there is just a
  // legitimate value, not an injection vector. See neutralizeCsvFormula.
  const str =
    typeof value === "string" ? neutralizeCsvFormula(value) : String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCSV(headers: string[], rows: (string | number)[][]): string {
  const lines = [headers.map(escapeCSV).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCSV).join(","));
  }
  return lines.join("\n");
}

export async function GET(req: NextRequest) {
  // READ: any team member (owner OR manager) of the brand may export CSVs.
  // Ownership checks below compare against the resolved brandId — NOT the
  // caller's userId (a team member never owns the cycle/campaign rows).
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const { searchParams } = req.nextUrl;
  const type = searchParams.get("type");
  const id = searchParams.get("id");
  const campaignId = searchParams.get("campaignId");

  if (type === "pay-cycle") {
    if (!id) {
      return NextResponse.json({ error: "id is required for pay-cycle export" }, { status: 400 });
    }

    const payCycle = await prisma.payCycle.findUnique({
      where: { id },
      include: {
        campaign: { select: { name: true } },
        entries: {
          include: { creator: { select: { name: true, email: true } } },
          orderBy: { totalPay: "desc" },
        },
      },
    });

    if (!payCycle || payCycle.brandId !== brandId) {
      return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
    }

    const headers = ["Creator", "Email", "Videos", "Views", "Base Pay", "Bonus", "Total"];
    const rows = payCycle.entries.map((e) => [
      // e.creator is null for a detached entry (creator deleted → creatorId SET
      // NULL); the row still exports with its frozen money amounts for audit.
      e.creator?.name ?? "Unknown",
      e.creator?.email ?? "",
      e.videoCount,
      e.totalViews,
      e.basePay.toFixed(2),
      e.bonusPay.toFixed(2),
      e.totalPay.toFixed(2),
    ]);

    const csv = buildCSV(headers, rows);
    const filename = `pay-cycle-${payCycle.campaign.name}-${payCycle.periodStart.toISOString().slice(0, 10)}.csv`;

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  if (type === "performance") {
    if (!campaignId) {
      return NextResponse.json({ error: "campaignId is required for performance export" }, { status: 400 });
    }

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { brandId: true, name: true },
    });

    if (!campaign || campaign.brandId !== brandId) {
      return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
    }

    const posts = await prisma.scheduledPost.findMany({
      where: {
        campaignId,
        status: "PUBLISHED",
        // "Mark Irrelevant" (brand lens): disowned videos drop out of the
        // performance CSV's videoCount/views, matching the leaderboard. The
        // flag propagates to every linked PlatformPost of the video.
        targets: {
          none: { platformPost: { markedIrrelevantAt: { not: null } } },
        },
      },
      select: {
        userId: true,
        user: { select: { name: true, email: true } },
        // Views come from the linked PlatformPost. `PostTarget.viewCount` is
        // write-dead since PR #1553 deleted its only writer, so every "Total
        // Views" column in this CSV exported 0.
        targets: { select: { platformPost: { select: { viewCount: true } } } },
      },
    });

    const creatorMap = new Map<
      string,
      { name: string; email: string; videoCount: number; totalViews: number }
    >();

    for (const post of posts) {
      const postViews = post.targets.reduce(
        (s, t) => s + (t.platformPost?.viewCount ?? 0),
        0,
      );
      const existing = creatorMap.get(post.userId);
      if (existing) {
        creatorMap.set(post.userId, {
          ...existing,
          videoCount: existing.videoCount + 1,
          totalViews: existing.totalViews + postViews,
        });
      } else {
        creatorMap.set(post.userId, {
          name: post.user.name ?? "Unknown",
          email: post.user.email ?? "",
          videoCount: 1,
          totalViews: postViews,
        });
      }
    }

    const headers = ["Creator", "Email", "Videos", "Views"];
    const rows = Array.from(creatorMap.values())
      .sort((a, b) => b.totalViews - a.totalViews)
      .map((c) => [c.name, c.email, c.videoCount, c.totalViews]);

    const csv = buildCSV(headers, rows);
    const filename = `performance-${campaign.name}.csv`;

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  return NextResponse.json({ error: "Invalid export type. Use: pay-cycle, performance" }, { status: 400 });
}
