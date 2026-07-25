/**
 * POST /api/sapient/scans — submit a video for a brain-response scan.
 * GET  /api/sapient/scans — list the caller's recent scans.
 *
 * MAX/ADMIN-gated + monthly-capped (lib/sapient/access). The scan runs async on
 * Sapient's side; a webhook + worker poll-sweep settle it later.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  requireSapientAccess,
  monthlyScanCount,
  SAPIENT_MONTHLY_SCAN_CAP,
} from "@/lib/sapient/access";
import {
  submitScan,
  SCAN_COST_CENTS,
  SapientApiError,
  type SapientModel,
} from "@/lib/sapient/client";
import { settleScanById } from "@/lib/sapient/settle";
import { resolveScanVideoUrl } from "@/lib/sapient/resolve-video-url";
import { normalizeStoredMediaUrl } from "@/lib/storage-url";

export const maxDuration = 60;

const submitSchema = z.object({
  source: z.enum([
    "UPLOAD",
    "PLATFORM_POST",
    "PUBLIC_CREATOR_VIDEO",
    "TREND_VIDEO",
    "URL",
  ]),
  videoUrl: z.string().url().max(2000),
  sourceId: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  model: z.enum(["mary", "qualia"]).optional(),
});

/** Public base URL for the completion webhook (omitted when not configured). */
function webhookUrl(): string | undefined {
  const base = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
  return base ? `${base.replace(/\/$/, "")}/api/webhooks/sapient` : undefined;
}

export async function POST(req: NextRequest) {
  const access = await requireSapientAccess();
  if (access.error) return access.error;
  const { userId, isAdmin } = access;

  if (!isAdmin) {
    const used = await monthlyScanCount(userId);
    if (used >= SAPIENT_MONTHLY_SCAN_CAP) {
      return NextResponse.json(
        {
          error: `Monthly scan limit reached (${SAPIENT_MONTHLY_SCAN_CAP}). Resets next month.`,
          used,
          cap: SAPIENT_MONTHLY_SCAN_CAP,
        },
        { status: 429 },
      );
    }
  }

  const parsed = submitSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { source, videoUrl, sourceId, title, model } = parsed.data;
  // Default to "qualia": Sapient temporarily disabled "mary". qualia is also
  // their stated default (richer model; $1.00/scan vs mary's $0.50).
  const scanModel: SapientModel = model ?? "qualia";

  // A pasted link may be an IG/TikTok PAGE url or a Drive share — resolve it to
  // a url Sapient can actually fetch (IG page → direct CDN video, Drive → direct
  // download). Bad/unresolvable IG links return a helpful 400 here.
  let scanUrl = videoUrl;
  if (source === "URL") {
    try {
      scanUrl = await resolveScanVideoUrl(videoUrl);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Could not read that link" },
        { status: 400 },
      );
    }
  }

  // SAPIENT FETCHES THIS URL ITSELF, from its own infrastructure — there is no
  // proxy, heal route or retry we control in that path. A `source: "MY_POST"`
  // scan passes `PlatformPost.mediaUrl` straight through (see
  // app/api/sapient/my-videos), and thousands of those rows still hold a
  // bare-bucket S3 URL, which 403s for an anonymous fetcher the moment the
  // bucket blocks public access. Host-swap onto the CDN before BOTH the submit
  // and the `SapientScan.videoUrl` write, so the persisted scan record is also
  // durable. No-ops for every non-bucket URL (IG/TikTok CDN, Drive, pasted
  // links) and when MEDIA_CDN_URL is unset.
  scanUrl = normalizeStoredMediaUrl(scanUrl) ?? scanUrl;

  try {
    const { scanId } = await submitScan({
      videoUrl: scanUrl,
      model: scanModel,
      webhookUrl: webhookUrl(),
    });

    const scan = await prisma.sapientScan.create({
      data: {
        scanId,
        userId,
        model: scanModel,
        status: "QUEUED",
        source,
        sourceId: sourceId ?? null,
        videoUrl: scanUrl,
        title: title ?? null,
        costCents: SCAN_COST_CENTS[scanModel],
      },
      select: { id: true, scanId: true, status: true, createdAt: true },
    });
    return NextResponse.json(scan, { status: 201 });
  } catch (err) {
    console.error("[sapient] submit failed:", err);
    const status = err instanceof SapientApiError ? 502 : 500;
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Could not submit the scan",
      },
      { status },
    );
  }
}

export async function GET() {
  const access = await requireSapientAccess();
  if (access.error) return access.error;

  // Self-heal: settle any of the caller's still-pending scans before listing.
  // The webhook can fail to arrive (NEXTAUTH_URL / Sapient delivery) and the
  // worker poll-sweep may lag, which would leave a finished scan stuck on
  // "Scanning…" in the history. Re-fetching here (bounded + best-effort) makes
  // just opening the page settle them. settleScanById is idempotent.
  const pending = await prisma.sapientScan.findMany({
    where: {
      userId: access.userId,
      status: { in: ["QUEUED", "RUNNING"] },
      scanId: { not: null },
    },
    select: { scanId: true },
    take: 8,
  });
  const pendingIds = pending
    .map((p) => p.scanId)
    .filter((id): id is string => id != null);
  if (pendingIds.length > 0) {
    await Promise.allSettled(pendingIds.map((id) => settleScanById(id)));
  }

  const scans = await prisma.sapientScan.findMany({
    where: { userId: access.userId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      status: true,
      source: true,
      title: true,
      videoUrl: true,
      overallScore: true,
      grade: true,
      viewOutlookTier: true,
      viewOutlookLeaning: true,
      engagementScore: true,
      buyIntentScore: true,
      persuasionScore: true,
      createdAt: true,
      completedAt: true,
    },
  });
  return NextResponse.json({ scans });
}
