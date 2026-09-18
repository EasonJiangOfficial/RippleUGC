/**
 * POST /api/feedback — submit an error/feedback report
 *
 * Stores a DebugRequest in the database with full user context,
 * and also sends an email notification to the site owner.
 * Rate limited to 3 requests per minute per IP. Requires authentication.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Resend } from "resend";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { resolveFromAddress } from "@/lib/email/providers";
import { emailUnsubscribeBlock } from "@/lib/email/brand";
import { meterUsage } from "@/lib/usage/meter";
import { userAttributionKey } from "@/lib/usage/attribution";

// Lazy init — instantiating Resend at module load throws "Missing API key"
// when RESEND_API_KEY is absent (e.g. during `next build`), failing the build.
let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}
const fromAddress = resolveFromAddress();

const errorLogEntrySchema = z.object({
  timestamp: z.string(),
  type: z.enum(["console", "error", "rejection", "fetch"]),
  message: z.string(),
  stack: z.string().optional(),
  url: z.string().optional(),
  status: z.number().optional(),
});

const feedbackSchema = z.object({
  errorMessage: z.string().min(1).max(2000),
  timestamp: z.string().min(1),
  pageUrl: z.string().url().max(2000),
  userAgent: z.string().max(500),
  userNote: z.string().max(2000).optional().default(""),
  errorLogs: z.array(errorLogEntrySchema).max(50).optional().default([]),
});

export async function POST(req: NextRequest) {
  // Auth check
  const { userId, session, error } = await requireSession();
  if (error) return error;

  // Rate limit: 3 per minute per IP
  const ip = getClientIp(req);
  const rl = await checkRateLimit(`feedback:${ip}`, { maxRequests: 3, windowSec: 60 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many reports. Please try again later." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } }
    );
  }

  // Parse body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = feedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { errorMessage, timestamp, pageUrl, userAgent, userNote, errorLogs } = parsed.data;
  const userEmail = session?.user?.email ?? "unknown";
  const userName = session?.user?.name ?? null;

  // Gather user context for debugging
  const [user, postCount, videoCount, accountCount, campaignCount] =
    await Promise.all([
      prisma.user.findUnique({
        where: { id: userId! },
        select: { plan: true, createdAt: true },
      }),
      prisma.scheduledPost.count({ where: { userId: userId! } }),
      prisma.video.count({ where: { userId: userId! } }),
      prisma.connectedAccount.count({ where: { userId: userId! } }),
      prisma.campaign.count({ where: { userId: userId! } }),
    ]);

  const accountAgeDays = user
    ? Math.floor(
        (Date.now() - user.createdAt.getTime()) / (1000 * 60 * 60 * 24)
      )
    : 0;

  // Store debug request in database
  const debugRequest = await prisma.debugRequest.create({
    data: {
      userId: userId!,
      userEmail,
      userName,
      userPlan: user?.plan ?? "FREE",
      userAgent,
      pageUrl,
      errorMessage,
      userNote: userNote || null,
      errorLogs: errorLogs.length > 0 ? errorLogs : undefined,
      totalPosts: postCount,
      totalVideos: videoCount,
      connectedAccounts: accountCount,
      totalCampaigns: campaignCount,
      accountAge: accountAgeDays,
      occurredAt: new Date(timestamp),
    },
  });

  // occurredAt BEFORE the provider call (meter.ts month-boundary contract).
  const emailOccurredAt = new Date();
  // Send email notification (non-blocking — don't fail the request if email fails)
  getResend().emails
    .send({
      from: fromAddress,
      to: fromAddress,
      subject: `[Ripple UGC] Debug Request #${debugRequest.id.slice(-6)} from ${userEmail}`,
      html: `
        <div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:32px;background:#09090b;color:#fff;border-radius:16px;">
          <h2 style="margin:0 0 16px;font-size:20px;color:#f87171;">Debug Request</h2>
          <table style="width:100%;border-collapse:collapse;">
            <tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">User</td>
              <td style="padding:8px 12px;color:#fff;font-size:13px;">${escapeHtml(userName ?? userEmail)} (${escapeHtml(userEmail)})</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">Plan</td>
              <td style="padding:8px 12px;color:#fff;font-size:13px;">${escapeHtml(user?.plan ?? "FREE")}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">Error</td>
              <td style="padding:8px 12px;color:#fca5a5;font-size:13px;">${escapeHtml(errorMessage)}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">Page</td>
              <td style="padding:8px 12px;color:#fff;font-size:13px;">${escapeHtml(pageUrl)}</td>
            </tr>
            <tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">Usage</td>
              <td style="padding:8px 12px;color:#fff;font-size:13px;">${postCount} posts, ${videoCount} videos, ${accountCount} accounts, ${campaignCount} campaigns (${accountAgeDays}d old)</td>
            </tr>
            ${
              userNote
                ? `<tr>
              <td style="padding:8px 12px;color:#a1a1aa;font-size:13px;white-space:nowrap;vertical-align:top;">User Note</td>
              <td style="padding:8px 12px;color:#fff;font-size:13px;background:#18181b;border-radius:8px;">${escapeHtml(userNote)}</td>
            </tr>`
                : ""
            }
          </table>
          <p style="margin:16px 0 0;font-size:12px;color:#71717a;">View in admin panel: /admin → Debug Requests</p>
          ${emailUnsubscribeBlock()}
        </div>
      `,
    })
    .then(async (sendResult) => {
      // Book ONLY a real send. The Resend SDK resolves with `error` set instead
      // of throwing on an API-level failure, so a booked email must have no
      // error. Feedback is user-initiated → attribute to the session user.
      // Rides the SAME non-blocking promise as the email itself (the handler has
      // already responded), matching the endpoint's existing fire-and-forget
      // email behavior. Awaited within the chain, fail-open (never throws).
      if (sendResult?.error) {
        console.error("Failed to send debug request email:", sendResult.error);
        return;
      }
      await meterUsage({
        attributionKey: userAttributionKey(userId!),
        userId: userId!,
        occurredAt: emailOccurredAt,
        provider: "email",
        operation: "send",
        unit: "send",
        quantity: 1,
      });
    })
    .catch((err: unknown) => {
      console.error("Failed to send debug request email:", err);
    });

  return NextResponse.json({ ok: true, id: debugRequest.id });
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
