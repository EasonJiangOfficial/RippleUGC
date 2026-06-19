/**
 * POST /api/posts/ensure-daily — generate today's REAL empty draft rows.
 *
 * The planner calls this once per local day (best-effort) before it fetches
 * /api/posts, so the posts list comes back already containing the freshly
 * created rows. For each ACTIVE campaign with `dailyVideos = N`, this ensures
 * N real, empty, fillable `ScheduledPost` draft rows exist for TODAY (in the
 * client's local timezone), accumulating day to day. See
 * lib/posts/ensure-daily-rows.ts for the full semantics (deficit-based,
 * idempotent, anti-runaway capped, publish-safe).
 *
 * The client supplies its local day + tz offset because `scheduledAt` is stored
 * as a UTC instant but displayed in the browser's LOCAL timezone — the server
 * needs both to place rows in the right local slots.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { ensureDailyRows } from "@/lib/posts/ensure-daily-rows";

// ─── Schema ────────────────────────────────────────────────────────────────

const ensureDailySchema = z.object({
  /** Client's local date — the day to fill. */
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD"),
  /**
   * `new Date().getTimezoneOffset()` (minutes). Real-world offsets span
   * UTC−14..UTC+14, i.e. getTimezoneOffset returns −840..840. Reject anything
   * outside that as malformed.
   */
  tzOffsetMinutes: z.number().int().min(-840).max(840),
});

// ─── POST ──────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const body = await req.json().catch(() => ({}));
    const parsed = ensureDailySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { today, tzOffsetMinutes } = parsed.data;

    const { created } = await ensureDailyRows({
      userId: userId!,
      today,
      tzOffsetMinutes,
    });

    return NextResponse.json({ created });
  } catch (err: unknown) {
    console.error("[posts/ensure-daily] POST error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
