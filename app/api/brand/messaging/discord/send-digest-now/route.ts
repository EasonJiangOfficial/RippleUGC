/**
 * "Send daily Discord digest NOW" — the org-level manual trigger.
 *
 * Instead of waiting for the 08:00 cron, a leader (brand OR community) can fire
 * the exact same sweep on demand. It reuses runDailyDiscordDigest with:
 *   - brandId scoped to the CALLER'S own org (a caller can never fan out sends
 *     to other orgs — the only org they can trigger is their own);
 *   - force=true so a creator already sent today STILL re-delivers (the cron's
 *     per-day idempotency is bypassed for this explicit manual action).
 *
 * The sweep is import-safe outside the worker: it only touches prisma + the
 * Discord HTTP API (no Redis/BullMQ), same deps as the per-creator test route.
 * Runs inline in the Next.js request (small org scale; well under the timeout).
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { runDailyDiscordDigest } from "@/worker/daily-discord-digest";

export async function POST() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  try {
    const summary = await runDailyDiscordDigest(new Date(), {
      force: true,
      brandId: brandId!,
    });
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    console.error(
      "[send-digest-now] sweep failed:",
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      { ok: false, error: "Could not send digests" },
      { status: 500 },
    );
  }
}
