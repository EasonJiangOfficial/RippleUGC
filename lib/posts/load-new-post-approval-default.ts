/**
 * Server read of the creator's "Require approval by default" switch
 * (`User.requireApprovalByDefault`, owner 2026-10-23) for a path that MINTS a
 * row. See `newPostRequireApproval` in ./new-post-defaults.ts.
 *
 * Kept out of new-post-defaults.ts because that module is client-safe and must
 * never import Prisma.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { newPostRequireApproval } from "./new-post-defaults";

/**
 * ⚠️ A MISSING COLUMN (P2022) FALLS BACK TO THE DEFAULT. Railway workers build
 * with `prisma generate` only; the migration lands in Vercel's production
 * build. A worker live before it must not stall Drive imports on this read.
 * Until the column exists nobody can have switched it on, so the default is
 * the true answer. Any other error propagates. Never pass a transaction: a
 * caught error would still abort it.
 */
export async function loadNewPostRequireApproval(
  userId: string,
  db: Pick<Prisma.TransactionClient, "user"> = prisma,
): Promise<boolean> {
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { requireApprovalByDefault: true },
    });
    return newPostRequireApproval(user);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code !== "P2022") throw err;
    console.warn("[new-post-defaults] User.requireApprovalByDefault not migrated yet; using the default");
    return newPostRequireApproval(null);
  }
}
