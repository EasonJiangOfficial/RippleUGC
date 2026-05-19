/**
 * POST /api/videos/from-drive-batch
 *
 * Download multiple Google Drive videos, upload each to Supabase Storage,
 * create Video records, and schedule posts (with PostTargets).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { uploadBuffer } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { postQueue } from "@/lib/queue";
import type { PublishJobData } from "@/lib/queue";
import { canCreatePost, incrementPostUsage } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import { gatePostingForAccounts } from "@/lib/providers/gate";

const MAX_SIZE = 500 * 1024 * 1024; // 500 MB

const fileSchema = z.object({
  driveFileId: z.string().regex(/^[a-zA-Z0-9_-]{10,80}$/, "Invalid Drive file ID"),
  filename: z.string().min(1),
  description: z.string().max(2200).optional().default(""),
  hashtags: z.string().max(2200).optional(),
  scheduledAt: z.string().datetime(),
  campaignId: z.string().min(1),
  accountIds: z.array(z.string()).min(1, "Select at least one account"),
});

const schema = z.object({
  files: z.array(fileSchema).min(1).max(50),
});

interface BatchResult {
  readonly filename: string;
  readonly videoId: string;
  readonly postId: string;
  readonly status: "success" | "error";
  readonly error?: string;
}

const EXT_MAP: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-msvideo": "avi",
};

/**
 * Download a file from Google Drive by file ID.
 * Uses the direct download URL pattern for publicly shared files.
 */
async function downloadFromDrive(fileId: string): Promise<{ buffer: Buffer; contentType: string }> {
  const downloadUrl = `https://drive.google.com/uc?export=download&id=${fileId}`;
  const res = await fetch(downloadUrl, { redirect: "follow" });

  if (!res.ok) {
    throw new Error(`Google Drive returned ${res.status}. Make sure the file is publicly accessible.`);
  }

  const contentType = res.headers.get("content-type") ?? "video/mp4";
  const buffer = Buffer.from(await res.arrayBuffer());

  if (buffer.length === 0) {
    throw new Error("Downloaded file is empty. Check that the Drive link is correct and publicly shared.");
  }

  if (buffer.length > MAX_SIZE) {
    throw new Error("File exceeds 500 MB limit.");
  }

  return { buffer, contentType };
}

export async function POST(req: NextRequest) {
  const { session, userId, error } = await requireSession();
  if (error) return error;

  const adminRole = (session?.user as { adminRole?: string } | undefined)?.adminRole;
  const email = session?.user?.email;
  // The per-account posting gate is enforced inside the per-file loop
  // below, once each file's accountIds is known.

  const rl = await checkRateLimit(`drive-batch:${userId}`, { maxRequests: 5, windowSec: 3600 });
  if (!rl.allowed) {
    return NextResponse.json({ error: "Batch upload rate limit reached. Try again later." }, { status: 429 });
  }

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { files } = parsed.data;
  const results: BatchResult[] = [];

  for (const file of files) {
    try {
      // Check plan limits for each post
      const planCheck = await canCreatePost(userId!);
      if (!planCheck.allowed) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: planCheck.reason,
        });
        continue;
      }

      // Verify all account IDs belong to the user
      const accounts = await prisma.connectedAccount.findMany({
        where: { id: { in: file.accountIds }, userId: userId! },
      });

      // Per-account posting gate — non-admins can only target POST_FOR_ME
      // accounts while our own Meta + TikTok approvals are pending.
      const gateFail = await gatePostingForAccounts({
        adminRole,
        email,
        connectedAccountIds: file.accountIds,
      });
      if (gateFail) {
        const gateBody = (await gateFail.json()) as { error?: string };
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: gateBody.error ?? "Posting not available for this account",
        });
        continue;
      }

      // TikTok requires per-post privacy + interaction + disclosure settings
      // (Content Sharing Guidelines Points 2-4). The Drive-batch flow has no
      // UI for those, so trying to publish would fail at the worker with
      // "TikTok target missing required privacy_level". Block early with a
      // clear message until per-file TikTok settings are added.
      const tikTokAccounts = accounts.filter((a) => a.platform === "TIKTOK");
      if (tikTokAccounts.length > 0) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error:
            "TikTok requires per-post settings (privacy, interactions, disclosure) that aren't supported in batch Drive uploads. Schedule TikTok posts individually from the planner.",
        });
        continue;
      }

      if (accounts.length !== file.accountIds.length) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "One or more selected accounts not found.",
        });
        continue;
      }

      // Verify campaign belongs to user
      const campaign = await prisma.campaign.findFirst({
        where: { id: file.campaignId, userId: userId! },
      });
      if (!campaign) {
        results.push({
          filename: file.filename,
          videoId: "",
          postId: "",
          status: "error",
          error: "Campaign not found.",
        });
        continue;
      }

      // Download from Google Drive
      const { buffer, contentType } = await downloadFromDrive(file.driveFileId);

      const ext = EXT_MAP[contentType] ?? "mp4";
      const videoId = createId();
      const storagePath = `${userId!}/${videoId}.${ext}`;
      const mimeType = contentType.startsWith("video/") ? contentType : "video/mp4";

      // Upload to Supabase Storage
      await uploadBuffer(storagePath, buffer, mimeType);

      // Create Video record
      await prisma.video.create({
        data: {
          id: videoId,
          userId: userId!,
          filename: file.filename,
          storagePath,
          sizeBytes: BigInt(buffer.length),
          mimeType,
        },
      });

      // Create ScheduledPost + PostTargets
      const scheduledDate = new Date(file.scheduledAt);

      // Brand campaigns with requireApproval must route through the brand's
      // approval queue instead of publishing directly. Skip the BullMQ enqueue
      // until the brand approves — the approve endpoint queues it then.
      const needsApproval =
        campaign.brandId !== null && campaign.requireApproval === true;
      const initialStatus = needsApproval ? "PENDING_APPROVAL" : "SCHEDULED";

      const post = await prisma.scheduledPost.create({
        data: {
          userId: userId!,
          videoId,
          description: file.description ?? "",
          scheduledAt: scheduledDate,
          status: initialStatus,
          ...(file.hashtags ? { hashtags: file.hashtags } : {}),
          campaignId: file.campaignId,
          targets: {
            create: accounts.map((a) => ({
              connectedAccountId: a.id,
              status: initialStatus,
            })),
          },
        },
      });

      await incrementPostUsage(userId!);

      if (!needsApproval) {
        const jobId = `post-${post.id}-${Date.now()}`;
        await prisma.scheduledPost.update({
          where: { id: post.id },
          data: { publishJobId: jobId },
        });
        const delayMs = Math.max(0, scheduledDate.getTime() - Date.now());
        await postQueue.add(
          "publish-post",
          { scheduledPostId: post.id } satisfies PublishJobData,
          { delay: delayMs, jobId }
        );
      }

      results.push({
        filename: file.filename,
        videoId,
        postId: post.id,
        status: "success",
      });
    } catch (err) {
      console.error(`[from-drive-batch] Error processing ${file.filename}:`, err);
      results.push({
        filename: file.filename,
        videoId: "",
        postId: "",
        status: "error",
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  }

  return NextResponse.json({ results });
}
