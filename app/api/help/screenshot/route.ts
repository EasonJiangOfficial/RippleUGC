/**
 * POST /api/help/screenshot — Get a presigned S3 URL for feedback screenshot upload
 *
 * Body: { contentType: string }
 * Returns: { uploadUrl: string, path: string }
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSignedUploadUrl } from "@/lib/storage";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

/**
 * Task #131: this route never had a SERVER-side size cap — only the client
 * (`components/help/FeedbackForm.tsx`) checked `file.size > 5 * 1024 * 1024`
 * before upload, which is exactly the "constrained only a client that chose
 * to be honest" gap this ticket is about. 5 MB matches that existing,
 * already-communicated UI limit ("Attach screenshot (max 5MB)") rather than
 * inventing a new number.
 */
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

const bodySchema = z.object({
  contentType: z.string().refine((t) => ALLOWED_TYPES.includes(t), {
    message: "Only JPEG, PNG, and WebP images are allowed",
  }),
  sizeBytes: z.number().int().positive().max(MAX_SCREENSHOT_BYTES).optional(),
});

export async function POST(req: NextRequest) {
  const { error: authError, userId } = await requireSession();
  if (authError) return authError;

  const rl = await checkRateLimit(`help-screenshot:${userId}`, {
    maxRequests: 10,
    windowSec: 3600,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Screenshot upload rate limit reached." },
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

  const ext = body.contentType.split("/")[1] === "jpeg" ? "jpg" : body.contentType.split("/")[1];
  const path = `feedback/${userId}/${Date.now()}.${ext}`;

  // Task #131: bind the declared size into the signature when supplied —
  // optional so an old client still gets a working URL.
  const uploadUrl = await createSignedUploadUrl(path, body.contentType, body.sizeBytes);

  return NextResponse.json({ uploadUrl, path });
}
