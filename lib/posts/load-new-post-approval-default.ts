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

export async function loadNewPostRequireApproval(
  userId: string,
  db: Pick<Prisma.TransactionClient, "user"> = prisma,
): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { requireApprovalByDefault: true },
  });
  return newPostRequireApproval(user);
}
