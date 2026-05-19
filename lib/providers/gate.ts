/**
 * Per-account posting gate.
 *
 * Background:
 *   Until our own Meta + TikTok approvals land we can't open posting
 *   universally — but the third-party provider POST_FOR_ME holds its own
 *   approved credentials, so non-admin users can post via those accounts.
 *
 * Rule (in order):
 *   1. Admin or reviewer (canPostForUser) → allow.
 *   2. All target accounts are POST_FOR_ME → allow.
 *   3. Otherwise → block (403 with POSTING_COMING_SOON_MESSAGE).
 *
 * Lives in lib/providers/ rather than lib/feature-flags because it needs
 * Prisma — feature-flags is bundled client-side.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { canPostForUser, buildPostingGateErrorJson } from "@/lib/feature-flags";

export async function gatePostingForAccounts(args: {
  adminRole: string | null | undefined;
  email: string | null | undefined;
  /** IDs of the ConnectedAccount rows being posted to. Empty/undefined
   *  is treated as "no specific targets known" — fall back to the
   *  user-level gate. */
  connectedAccountIds?: string[];
}): Promise<NextResponse | null> {
  if (canPostForUser(args.adminRole, args.email)) return null;

  const ids = args.connectedAccountIds ?? [];
  if (ids.length === 0) {
    return NextResponse.json(buildPostingGateErrorJson(), { status: 403 });
  }

  const accounts = await prisma.connectedAccount.findMany({
    where: { id: { in: ids } },
    select: { provider: true },
  });
  if (accounts.length === 0) {
    return NextResponse.json(buildPostingGateErrorJson(), { status: 403 });
  }
  const allViaProvider = accounts.every((a) => a.provider === "POST_FOR_ME");
  if (allViaProvider) return null;

  return NextResponse.json(buildPostingGateErrorJson(), { status: 403 });
}
