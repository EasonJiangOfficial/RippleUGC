/**
 * POST /api/help/feedback — Submit user feedback (bugs, feature requests, etc.)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { deleteStorageObject, headObject } from "@/lib/storage";
import { MAX_SCREENSHOT_BYTES } from "@/app/api/help/screenshot/route";

const bodySchema = z.object({
  category: z.enum(["BUG", "FEATURE_REQUEST", "USABILITY", "OTHER"]),
  message: z.string().min(10, "Message must be at least 10 characters").max(5000),
  pageUrl: z.string().optional(),
  userAgent: z.string().optional(),
  screenshotPath: z.string().optional(),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  const rl = await checkRateLimit(`help-feedback:${userId}`, {
    maxRequests: 5,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Feedback rate limit reached. Try again later." },
      { status: 429 },
    );
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.errors.map((e) => e.message).join(", ")
        : "Invalid request body";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { email: true, name: true },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // Task #131 — `screenshotPath` is a client-supplied string with no prior
  // verification: nothing stopped it from naming another user's
  // `feedback/{otherUserId}/...` key (an IDOR read via the admin-facing
  // feedback list) or an object that was never actually uploaded, oversized,
  // or the wrong type. OWNERSHIP FIRST, before any I/O or delete — a path
  // outside this user's own prefix is refused outright and never touched.
  // A path that passes ownership but fails the `headObject` re-verify is
  // dropped (and, since we've just proven we own it, deleted) rather than
  // failing the whole submission — the feedback text matters more than the
  // screenshot, and a failed/abandoned upload is a benign, expected case.
  let screenshotPath = body.screenshotPath;
  if (screenshotPath !== undefined) {
    const ownPrefix = `feedback/${userId}/`;
    if (!screenshotPath.startsWith(ownPrefix) || screenshotPath.includes("..")) {
      return NextResponse.json({ error: "Invalid screenshot path" }, { status: 400 });
    }
    const head = await headObject(screenshotPath);
    if (!head || (head.contentLength ?? 0) <= 0) {
      screenshotPath = undefined;
    } else if (
      (head.contentLength ?? 0) > MAX_SCREENSHOT_BYTES ||
      !head.contentType ||
      !["image/jpeg", "image/png", "image/webp"].includes(head.contentType)
    ) {
      await deleteStorageObject(screenshotPath).catch(() => {});
      screenshotPath = undefined;
    }
  }

  const feedback = await prisma.feedback.create({
    data: {
      userId: userId!,
      userEmail: user.email,
      userName: user.name,
      category: body.category,
      message: body.message,
      pageUrl: body.pageUrl,
      userAgent: body.userAgent,
      screenshotPath,
    },
  });

  return NextResponse.json({ data: { id: feedback.id } }, { status: 201 });
}
