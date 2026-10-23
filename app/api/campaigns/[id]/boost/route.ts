/**
 * ⛔ RETIRED 2026-10-21. Boosting a UGC deal (GET quote, POST boost, DELETE un-boost).
 *
 * Owner, verbatim: "turn off boosted posting across the board for everyone,
 * swello is disconinuiign services" and "prevent peopel from using boosted or
 * making boosted campaigns". Every verb answers 410 so an old client or a
 * direct API call gets a clear, final refusal instead of a 404 or a write.
 */
import { NextResponse } from "next/server";

// Variadic so every existing caller (Next, old tests) still type-checks.
async function boostedRetired(..._args: unknown[]): Promise<NextResponse> {
  return NextResponse.json(
    { code: "BOOSTED_RETIRED", error: "Boosted posting has ended" },
    { status: 410 },
  );
}

export const GET = boostedRetired;
export const POST = boostedRetired;
export const DELETE = boostedRetired;
