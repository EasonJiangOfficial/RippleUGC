/**
 * GET /api/public/early-bird
 *
 * PUBLIC, no auth. Powers the "Only N of 100 early-bird spots left"
 * countdown on the landing #pricing section, /pricing and /pricing/decide.
 *
 * Response: { total: 100, taken, remaining }
 *   - taken     — real creator signups (see lib/early-bird.ts for the
 *                 filter), capped at `total` so the public payload never
 *                 reveals the exact user count once the cohort is full.
 *   - remaining — max(0, total - signups).
 *
 * Caching: the DB count is wrapped in unstable_cache (5 min) and the
 * response carries s-maxage so the CDN absorbs landing-page traffic. The
 * route itself is force-dynamic so the build never needs a database.
 */
import { NextResponse } from "next/server";
import {
  EARLY_BIRD_TOTAL,
  EARLY_BIRD_REVALIDATE_SECONDS,
  getEarlyBirdSignupCount,
} from "@/lib/early-bird";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const signups = await getEarlyBirdSignupCount();
    const taken = Math.min(signups, EARLY_BIRD_TOTAL);
    const remaining = Math.max(EARLY_BIRD_TOTAL - signups, 0);

    return NextResponse.json(
      { total: EARLY_BIRD_TOTAL, taken, remaining },
      {
        headers: {
          "Cache-Control": `public, s-maxage=${EARLY_BIRD_REVALIDATE_SECONDS}, stale-while-revalidate=${EARLY_BIRD_REVALIDATE_SECONDS * 2}`,
        },
      },
    );
  } catch (err) {
    console.error("[public/early-bird] count failed:", err);
    return NextResponse.json(
      { error: "Early-bird availability is unavailable right now" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
