/**
 * POST /api/help/feedback — Submit user feedback (bugs, feature requests, etc.)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";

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

  const feedback = await prisma.feedback.create({
    data: {
      userId: userId!,
      userEmail: user.email,
      userName: user.name,
      category: body.category,
      message: body.message,
      pageUrl: body.pageUrl,
      userAgent: body.userAgent,
      screenshotPath: body.screenshotPath,
    },
  });

  return NextResponse.json({ data: { id: feedback.id } }, { status: 201 });
}
