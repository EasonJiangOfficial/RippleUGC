import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { pfmMayOverwriteRow, youtubeDirectRolloutMode } from "@/lib/providers/youtube-rollout";

/** Shared persistence edge for PFM reconcile and account webhooks. */
export async function upsertPfmAccount(
  args: Pick<Prisma.ConnectedAccountUpsertArgs, "where" | "create" | "update">,
  db = prisma,
) {
  const identity = args.where.userId_platform_platformUserId;
  if (identity?.platform !== "YOUTUBE" || youtubeDirectRolloutMode() === "off") {
    return db.connectedAccount.upsert(args);
  }

  // The earlier read in each caller is only an optimization. The direct
  // callback may convert the row after that read. Ensure it exists without
  // changing an existing row, then condition the entire PFM write (including
  // credentials and campaign) on it STILL not being direct at the write edge.
  // The unique channel key handles a simultaneous insert. No transaction or
  // new lock is needed: conversion either precedes this conditional write
  // (which then matches zero rows), or follows it and wins with fresh tokens.
  await db.connectedAccount.upsert({ ...args, update: {} });
  const written = await db.connectedAccount.updateMany({
    where: { ...identity, provider: { not: "YOUTUBE_DIRECT" } },
    data: args.update as Prisma.ConnectedAccountUpdateManyMutationInput,
  });
  if (written.count === 0) return null;
  const account = await db.connectedAccount.findUnique({ where: args.where });
  // Do not schedule PFM sync/attach work from a stale copy if conversion won
  // between the write and this read. A missing row is equally not ours to use.
  return account && pfmMayOverwriteRow(account) ? account : null;
}
