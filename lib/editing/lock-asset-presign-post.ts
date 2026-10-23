import type { Prisma } from "@prisma/client";

/** Called inside the presign transaction before any asset row is inserted. */
export async function lockAssetPresignPost(
  tx: Prisma.TransactionClient,
  postId: string,
  userId: string,
): Promise<"READY" | "NOT_FOUND" | "CANCELLED"> {
  const rows = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT status FROM "ScheduledPost"
    WHERE id = ${postId} AND "userId" = ${userId}
    FOR UPDATE
  `;
  if (rows.length === 0) return "NOT_FOUND";
  return rows[0].status === "CANCELLED" ? "CANCELLED" : "READY";
}
