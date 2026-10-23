import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { editRequestIdFromClientKey, resolveClientKeyCollision } from "@/lib/editor/requests";

type Submission = {
  clientKey?: string;
  referenceVideoId: string;
  referenceVideoType?: string | null;
  campaignId?: string | null;
  scheduledPostId?: string | null;
  autoEdit?: boolean;
  storagePaths?: string[];
  videoCount?: number;
  plannedPostIds?: string[];
  ingredientGroups?: string[][];
};

/** Recover a committed job before evaluating eligibility for a NEW paid job.
 * Additional clips still use the ordinary eligibility/verification/append path.
 * A key cannot be reused to claim success for a different target or reference.
 */
export async function findExactEditSubmissionReplay(creatorUserId: string, input: Submission, db: Prisma.TransactionClient = prisma) {
  if (!input.clientKey) return null;
  const existing = await db.editRequest.findUnique({
    where: { id: editRequestIdFromClientKey(creatorUserId, input.clientKey) },
  });
  if (!existing || existing.creatorUserId !== creatorUserId) return null;
  const collision = resolveClientKeyCollision(existing, creatorUserId);
  if (collision && !collision.ok) return {
    status: collision.status,
    body: { error: collision.message, reason: collision.reason },
  };
  if (existing.referenceVideoId !== input.referenceVideoId.trim()
    || (existing.referenceVideoType ?? null) !== (input.referenceVideoType ?? null)
    || (existing.campaignId ?? null) !== (input.campaignId ?? null)
    || (existing.scheduledPostId ?? null) !== (input.scheduledPostId ?? null)
    || existing.autoEdit !== (input.autoEdit === true)
    || JSON.stringify(existing.plannedPostIds ?? null) !== JSON.stringify(input.plannedPostIds ?? null)
    || JSON.stringify(existing.ingredientGroups ?? null) !== JSON.stringify(input.ingredientGroups ?? null)
    || existing.videoCount !== (input.videoCount ?? 1)) return {
    status: 409,
    body: { error: "This request key belongs to another editing submission. Return to the saved request before trying again.", reason: "REQUEST_IDENTITY_CONFLICT" },
  };
  const assets = await db.editRequestAsset.findMany({
    where: { editRequestId: existing.id }, select: { storagePath: true },
  });
  const saved = new Set(assets.map(asset => asset.storagePath));
  const submitted = new Set(input.storagePaths ?? []);
  if ([...submitted].some(path => !saved.has(path))) return null;
  return {
    status: 200,
    body: { ok: true, editRequestId: existing.id, creditsCharged: existing.creditsCharged, duplicate: true },
  };
}
