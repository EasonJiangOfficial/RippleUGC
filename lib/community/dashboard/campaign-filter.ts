/**
 * Optional single-campaign narrowing for Top Videos / Latest Posts reads.
 *
 * ANDed onto an existing ConnectedAccount predicate so tenant / member-
 * visibility scopes can never widen — a foreign campaignId can only yield
 * an empty page, never a cross-tenant leak.
 */
import type { Prisma } from "@prisma/client";

/**
 * Merge an optional `campaignId` filter into an existing accountWhere.
 * Empty / null / undefined `campaignId` leaves the input unchanged
 * (including `undefined` → still `undefined`, so callers that omit
 * accountWhere stay byte-identical).
 */
export function withOptionalCampaignId(
  accountWhere: Prisma.ConnectedAccountWhereInput | undefined,
  campaignId: string | null | undefined,
): Prisma.ConnectedAccountWhereInput | undefined {
  const id = typeof campaignId === "string" ? campaignId.trim() : "";
  if (!id) return accountWhere;
  if (!accountWhere) return { campaignId: id };
  return { AND: [accountWhere, { campaignId: id }] };
}

/** Read `?campaignId=` from a URLSearchParams; empty/missing → undefined. */
export function readCampaignIdParam(
  params: URLSearchParams,
): string | undefined {
  const raw = params.get("campaignId");
  if (raw == null) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
