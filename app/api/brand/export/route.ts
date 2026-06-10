import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

function escapeCSV(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  if (str.includes(",") || str.includes('"') || str.includes("\n")) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCSV(headers: string[], rows: (string | number)[][]): string {
  const lines = [headers.map(escapeCSV).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCSV).join(","));
  }
  return lines.join("\n");
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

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

    if (!payCycle || payCycle.brandId !== userId!) {
      return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
    }

    const headers = ["Creator", "Email", "Videos", "Views", "Base Pay", "Bonus", "Total"];
    const rows = payCycle.entries.map((e) => [
      e.creator.name ?? "Unknown",
      e.creator.email ?? "",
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

    if (!campaign || campaign.brandId !== userId!) {
      return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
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
        targets: { select: { viewCount: true } },
      },
    });

    const creatorMap = new Map<
      string,
      { name: string; email: string; videoCount: number; totalViews: number }
    >();

    for (const post of posts) {
      const postViews = post.targets.reduce((s, t) => s + (t.viewCount ?? 0), 0);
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
