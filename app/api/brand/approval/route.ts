import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getPublicUrl } from "@/lib/storage";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Check if user is a brand or brand team member
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  // Find campaigns owned by this brand, or where user is a team member
  const brandTeamMemberships = await prisma.brandTeamMember.findMany({
    where: { userId: userId! },
    select: { brandId: true },
  });

  const brandIds = brandTeamMemberships.map((m) => m.brandId);
  if (user?.role === "BRAND") {
    brandIds.push(userId!);
  }

  if (brandIds.length === 0) {
    return NextResponse.json([]);
  }

  const campaigns = await prisma.campaign.findMany({
    where: { brandId: { in: brandIds } },
    select: { id: true },
  });

  const campaignIds = campaigns.map((c) => c.id);
  if (campaignIds.length === 0) {
    return NextResponse.json([]);
  }

  const posts = await prisma.scheduledPost.findMany({
    where: {
      campaignId: { in: campaignIds },
      status: "PENDING_APPROVAL",
    },
    orderBy: { scheduledAt: "asc" },
    include: {
      video: {
        select: { id: true, filename: true, storagePath: true, thumbnailPath: true, mimeType: true },
      },
      user: {
        select: { id: true, name: true, email: true, image: true },
      },
      campaign: {
        select: { id: true, name: true, color: true, brandId: true },
      },
    },
  });

  // Attach a playable URL for each post's video so the brand can preview
  // before approving. The S3 bucket is public-read (used for Instagram/TikTok
  // publishing), so getPublicUrl is safe here.
  const enriched = posts.map((p) => ({
    ...p,
    video: p.video
      ? {
          ...p.video,
          url: getPublicUrl(p.video.storagePath),
          thumbnailUrl: p.video.thumbnailPath ? getPublicUrl(p.video.thumbnailPath) : null,
        }
      : null,
  }));

  return NextResponse.json(enriched);
}
