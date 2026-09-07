/**
 * GET /api/admin/inspiration/popular-review
 *
 * The popular-creator approve/reject queue (owner ruling 2026-07-26: "notify
 * me in admin page and I manually get to reject or approve them to be a
 * popular creator"). Read-only on purpose — the two DECISIONS reuse the
 * existing override endpoint:
 *
 *   Approve → POST /api/admin/inspiration/popular { override: "PROMOTE" }
 *   Reject  → POST /api/admin/inspiration/popular { override: "EXCLUDE" }
 *
 * There is deliberately no write handler here. Approve and reject are exactly
 * the promote and remove decisions that already exist, applied from a
 * different screen; giving them a second write path would mean two places
 * that have to agree about the override flags forever.
 *
 * Returns `{ count, truncated, candidates }`. `count` is the UNCAPPED total so
 * the admin tab's badge is honest even when the list itself is truncated.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { listPopularReviewQueue } from "@/lib/inspiration/popular-review-queue";
import { routeHandler } from "@/lib/api/json-boundary";

async function getHandler() {
  const { error } = await requireAdmin("page:inspiration-content");
  if (error) return error;

  const queue = await listPopularReviewQueue();
  return NextResponse.json(queue);
}

export const GET = routeHandler(
  "admin/inspiration/popular-review GET",
  getHandler,
);
