/**
 * GET /api/brand/approval
 *
 * List every post awaiting brand approval (status PENDING_APPROVAL) across the
 * campaigns owned by the caller's brand. This is the data source for the
 * on-site approval queue and the always-available backstop for the
 * DISCORD/SLACK modes (a held post is decidable here even if the bot send
 * failed or the creator had no mapped channel).
 *
 * Authorization (IDOR-safe): the caller's brandId is resolved server-side via
 * requireBrandSession; the query is scoped to `campaign.brandId === brandId`.
 * Only brand-sponsored campaigns can ever produce a PENDING_APPROVAL row, so
 * this list is brand-managed by construction.
 *
 * Video previews use SIGNED URLs (Supabase Storage is private — project
 * CLAUDE.md / plan D7), with a short TTL.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { createSignedDownloadUrl } from "@/lib/storage";
import { facebookCrosspostUnits } from "@/lib/plan/premium-rail";

/** Signed-URL TTL for the on-site preview (10 min). */
const PREVIEW_TTL_SECONDS = 600;

export async function GET(_req: NextRequest) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const posts = await prisma.scheduledPost.findMany({
    where: {
      status: "PENDING_APPROVAL",
      campaign: { brandId },
    },
    orderBy: { scheduledAt: "asc" },
    take: 200,
    select: {
      id: true,
      description: true,
      scheduledAt: true,
      rejectionReason: true,
      createdAt: true,
      premiumRail: true,
      user: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true, boostedFacebookCrosspost: true } },
      video: { select: { id: true, filename: true, storagePath: true } },
      targets: {
        select: {
          id: true,
          igFacebookCrosspost: true,
          connectedAccount: {
            select: { id: true, platform: true, username: true, provider: true, swelloAccountMapping: { select: { facebookLinked: true } } },
          },
        },
      },
    },
  });

  // Resolve signed preview URLs in parallel (best-effort — a missing object
  // yields a null url rather than failing the whole list).
  const withUrls = await Promise.all(
    posts.map(async (post) => {
      let videoUrl: string | null = null;
      if (post.video?.storagePath) {
        try {
          videoUrl = await createSignedDownloadUrl(
            post.video.storagePath,
            PREVIEW_TTL_SECONDS,
          );
        } catch {
          videoUrl = null;
        }
      }
      const { targets, campaign, ...rest } = post;
      return {
        ...rest,
        campaign: campaign ? { id: campaign.id, name: campaign.name } : null,
        targets: targets.map((t) => ({ id: t.id, connectedAccount: t.connectedAccount ? { id: t.connectedAccount.id, platform: t.connectedAccount.platform, username: t.connectedAccount.username } : null })),
        facebookCrosspostUnits: facebookCrosspostUnits(targets, campaign?.boostedFacebookCrosspost === true),
        video: post.video
          ? { id: post.video.id, filename: post.video.filename, videoUrl }
          : null,
      };
    }),
  );

  return NextResponse.json(withUrls);
}
