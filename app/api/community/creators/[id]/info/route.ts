/**
 * Community leader — per-member PERSONAL INFO (phone, weekly meeting, portfolio).
 *  - GET   /api/community/creators/[id]/info → stored info + member email +
 *          a suggested portfolio URL auto-resolved from their Ripple portfolio
 *  - PATCH /api/community/creators/[id]/info → leader updates the fields
 *
 * IDOR-safe: requireCommunityLeader resolves the acting community, and we verify
 * [id] is a current member of it before reading/writing (404 otherwise — no
 * existence leak), exactly like the per-creator to-dos routes.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireCommunityLeader } from "@/lib/community/auth";
import { resolveMemberPortfolioUrl } from "@/lib/community/creator-info";
import { resolveDigestDiscordStatus } from "@/lib/community/discord-digest";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { httpUrlSchema } from "@/lib/portfolio/schema";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(communityId!, id))) {
    return NextResponse.json({ error: "Not a member of this community" }, { status: 404 });
  }

  const [membership, member, discord] = await Promise.all([
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: communityId!, creatorId: id } },
      select: {
        phone: true,
        meetingDayOfWeek: true,
        meetingTime: true,
        portfolioUrl: true,
        discordDigestEnabled: true,
      },
    }),
    prisma.user.findUnique({ where: { id }, select: { email: true } }),
    resolveDigestDiscordStatus(communityId!, id),
  ]);

  const suggestedPortfolioUrl = await resolveMemberPortfolioUrl({
    id,
    email: member?.email ?? null,
  });

  return NextResponse.json({
    info: {
      phone: membership?.phone ?? null,
      meetingDayOfWeek: membership?.meetingDayOfWeek ?? null,
      meetingTime: membership?.meetingTime ?? null,
      portfolioUrl: membership?.portfolioUrl ?? null,
      discordDigestEnabled: membership?.discordDigestEnabled ?? false,
    },
    email: member?.email ?? null,
    suggestedPortfolioUrl,
    // Delivery readiness for the daily Discord digest (drives the card's warning
    // when the toggle is on but Discord isn't connected / no channel is mapped).
    discord,
  });
}

// 24-hour wall-clock "HH:MM".
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
// Map "" → null (cleared field) but leave undefined as undefined (omitted →
// not updated), so this is a true partial PATCH.
const blankToNull = (v: unknown) => (v === "" ? null : v);

const patchSchema = z.object({
  phone: z.preprocess(
    blankToNull,
    z.string().trim().max(40).nullable().optional(),
  ),
  meetingDayOfWeek: z.preprocess(
    blankToNull,
    z.coerce.number().int().min(0).max(6).nullable().optional(),
  ),
  meetingTime: z.preprocess(
    blankToNull,
    z.string().regex(HHMM, "Meeting time must be HH:MM (24-hour)").nullable().optional(),
  ),
  // Hardened http(s)-only schema (same one the roadmap-fields URL type and
  // the portfolio-maker form use) — a bare z.string().url() accepts
  // `javascript:`/`data:`/`file:` schemes into this SAME BrandMembership
  // column, which read surfaces could later render as a plain href.
  portfolioUrl: z.preprocess(
    blankToNull,
    httpUrlSchema().nullable().optional(),
  ),
  discordDigestEnabled: z.boolean().optional(),
});

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { communityId, error } = await requireCommunityLeader();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(communityId!, id))) {
    return NextResponse.json({ error: "Not a member of this community" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Only update fields actually present in the body (undefined = untouched).
  const data: {
    phone?: string | null;
    meetingDayOfWeek?: number | null;
    meetingTime?: string | null;
    portfolioUrl?: string | null;
    discordDigestEnabled?: boolean;
  } = {};
  if (parsed.data.phone !== undefined) data.phone = parsed.data.phone;
  if (parsed.data.meetingDayOfWeek !== undefined)
    data.meetingDayOfWeek = parsed.data.meetingDayOfWeek;
  if (parsed.data.meetingTime !== undefined) data.meetingTime = parsed.data.meetingTime;
  if (parsed.data.portfolioUrl !== undefined) data.portfolioUrl = parsed.data.portfolioUrl;
  if (parsed.data.discordDigestEnabled !== undefined)
    data.discordDigestEnabled = parsed.data.discordDigestEnabled;

  await prisma.brandMembership.update({
    where: { brandId_creatorId: { brandId: communityId!, creatorId: id } },
    data,
  });

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("community/creators/[id]/info PATCH", patchHandler);
