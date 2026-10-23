/**
 * POST /api/inspiration/transcribe-url — resolve a pasted TikTok / Instagram /
 * YouTube link into an inspiration-library reference row so the EXISTING
 * transcription pipeline (POST /api/transcribe + useReferenceTranscript) can
 * run against it.
 *
 * Body: { url: string }
 * 200 { referenceVideoId, referenceType }
 *
 * ## Why this route exists at all
 *
 * `/api/transcribe` takes a `videoId` — a library ROW id — never a URL. It was
 * `requireSession()`-only on the reasoning that it merely replays inspiration
 * rows we already hold; it is `requireInspirationUser()` since 2026-09-03, when
 * the library itself moved to PRO. That reasoning never survived a URL box
 * anyway, where the user picks arbitrary NEW media: bolting a resolver onto a
 * session-only route would have handed every account unlimited arbitrary-URL
 * scraping plus ASR that paying users fund. So the URL→row step lives here,
 * behind its own gate and per-user rate limit, and hands the resolved row id
 * back to the client, which then drives the unchanged /api/transcribe contract.
 * Every cache and budget on that path (the cross-table transcript cache, the
 * per-user hourly ASR rate limit, and the shared daily ASR budget) stays
 * exactly where it is.
 *
 * ⬅️ THE GATE IS `requireInspirationUser()` NOW, NOT `requireProUser()`
 * (2026-09-03). The two admit the identical three plans today, so this is not
 * a behaviour change — it is a NAMING one, and it is the point: this route is
 * the inspiration library's URL intake, so it must move with the LIBRARY's
 * rule and not with the unrelated PRO+ human-fulfilment rule that
 * `requireProUser` exists to express. See `INSPIRATION_PLANS`
 * (lib/plan-entitlement.ts) for why the two sets are kept apart even though
 * they currently hold the same three strings.
 *
 * ## This route WRITES
 *
 * `resolvePublicCreatorVideoFromUrl` reuses a library row when it has one and
 * otherwise scrapes once and creates PublicCreator + PublicCreatorVideo rows.
 * That scrape is metered and can take ~60s, hence the same 10/min/user limit
 * the sibling paste-and-attach route uses.
 *
 * Errors: 400 unparseable URL (no scrape, no rows written) · 401/403 gate ·
 * 422 valid URL we could not scrape (private / deleted / age-gated — the
 * message is the resolver's per-mode user copy, never a vendor detail) ·
 * 429 rate limit · 500 unexpected.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { z } from "zod";
import { requireInspirationUser } from "@/lib/plan";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  resolvePublicCreatorVideoFromUrl,
  InvalidReferenceUrlError,
  ReferenceScrapeError,
} from "@/lib/posts/reference-from-url";
import { prewarmTranscription } from "@/lib/inspiration/prewarm-transcription";

const bodySchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
  })
  .strict();

export async function POST(req: NextRequest) {
  const { userId, error } = await requireInspirationUser();
  if (error) return error;

  const rl = await checkRateLimit(`inspiration-transcribe-url:${userId}`, {
    maxRequests: 10,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error:
          "You're transcribing links too quickly. Please try again in a minute.",
      },
      { status: 429 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  try {
    const resolved = await resolvePublicCreatorVideoFromUrl(parsed.data.url);
    // Pre-warm: the user's next action is ALWAYS "Transcribe", so start the
    // job now instead of waiting for the click. By the time they click, the
    // POST usually returns 200 from the persisted row rather than 202 + a
    // wait. `after()` runs it once the response is already on its way, so the
    // paste itself is not slowed down at all.
    // Guarded: `after()` throws outside a request scope, and a pre-warm must
    // never be able to turn a successful resolve into an error response.
    try {
      after(() =>
        prewarmTranscription(resolved.referenceVideoId, resolved.type, userId!),
      );
    } catch {
      // No `after()` here — the user's click still drives the real request.
    }
    return NextResponse.json({
      referenceVideoId: resolved.referenceVideoId,
      referenceType: resolved.type,
    });
  } catch (err) {
    if (err instanceof InvalidReferenceUrlError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    if (err instanceof ReferenceScrapeError) {
      // Already user-facing per-mode copy (InstagramMetadataUnavailableError's
      // `userMessage`, the looter2 budget line, or the platform's own) — see
      // lib/posts/reference-from-url.ts#userFacingScrapeMessage.
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    console.error("[inspiration/transcribe-url] Failed:", err);
    return NextResponse.json(
      { error: "Could not look up that link." },
      { status: 500 },
    );
  }
}
