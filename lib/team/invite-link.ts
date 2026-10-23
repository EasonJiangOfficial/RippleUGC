/**
 * Shareable staff-invite LINK helper — shared by the brand
 * (`/api/brand/team/invite-link`) and community
 * (`/api/community/team/invite-link`) owner-only routes, mirroring how the
 * team invite ROUTES delegate to lib/team/provision.ts.
 *
 * A TeamInvite is a REUSABLE link (unlike the single-use, email-bound creator
 * BrandInvite): one URL an org OWNER shares so an EDITOR/VA/MANAGER can
 * register (choosing their OWN password) and be auto-attached to the org as
 * that role. The role is SERVER-SET from the token — the invitee can never
 * pick or escalate it — and the whole flow is MONEY-FREE (it only grants a
 * BrandTeamMember staff seat).
 *
 * "One active link per (org, role)" is the norm: {@link createOrRotateTeamInvite}
 * revokes any existing active link for that org+role before inserting a fresh
 * token, exactly like regenerating a community invite code.
 *
 * The link URL is always ABSOLUTE via appUrl() (NEXT_PUBLIC_APP_URL ||
 * NEXTAUTH_URL || the hardcoded prod host) so a link shared from any
 * process/replica is never scheme-less.
 */
import crypto from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/email/app-url";

/** The only roles a shareable link may grant. Never taken from the invitee. */
export type TeamInviteRole = "EDITOR" | "HEAD_EDITOR" | "VA" | "MANAGER";

export const TEAM_INVITE_ROLES: readonly TeamInviteRole[] = [
  "EDITOR",
  "HEAD_EDITOR",
  "VA",
  "MANAGER",
];

export function isTeamInviteRole(value: unknown): value is TeamInviteRole {
  return (
    value === "EDITOR" || value === "HEAD_EDITOR" || value === "VA" || value === "MANAGER"
  );
}

/** Public, safe summary of a link row (no internal-only fields leaked). */
export interface TeamInviteSummary {
  id: string;
  role: string;
  token: string;
  /** Absolute, shareable URL. */
  url: string;
  useCount: number;
  /** null = unlimited. */
  maxUses: number | null;
  /** ISO string, or null when it never expires. */
  expiresAt: string | null;
  createdAt: string;
}

/** Lifecycle state of a link, derived purely from its row + the clock. */
export type TeamInviteState = "valid" | "revoked" | "expired" | "exhausted";

/** Minimal row shape the pure state check needs (test-friendly). */
export interface TeamInviteStateRow {
  revokedAt: Date | null;
  expiresAt: Date | null;
  maxUses: number | null;
  useCount: number;
}

/**
 * Derive a link's usability from its row alone — no DB access, so both the
 * public GET meta route and the accept transaction share one definition of
 * "still usable". Order matters: revoked beats expired beats exhausted.
 */
export function teamInviteState(
  row: TeamInviteStateRow,
  now: Date = new Date(),
): TeamInviteState {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  if (row.maxUses != null && row.useCount >= row.maxUses) {
    return "exhausted";
  }
  return "valid";
}

/** crypto-random, URL-safe token (no padding, no reserved chars). */
export function generateInviteToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

/** Compose the absolute, shareable accept URL for a token. */
export function teamInviteUrl(token: string): string {
  return `${appUrl()}/team-invite/${token}`;
}

/**
 * Accept either a bare token or a pasted `/team-invite/<token>` URL (any
 * host) and return just the token. Editors were asked to type "the team
 * code" — the only thing an org can hand out today is this link's token, so
 * this makes pasting the FULL link work too instead of forcing the person to
 * hand-extract the trailing segment. No match → return the trimmed input
 * unchanged (treated as a bare token, and validated as one).
 */
export function extractInviteToken(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/team-invite\/([^/?#\s]+)/);
  return match ? match[1] : trimmed;
}

/** Lost the maxUses race, or a revoke/expiry landed mid-claim — roll back. */
export class TeamInviteExhaustedError extends Error {
  constructor() {
    super("Invite exhausted");
    this.name = "TeamInviteExhaustedError";
  }
}

/**
 * Claim one use of an already-validated (state === "valid") TeamInvite row,
 * INSIDE the caller's transaction. Re-asserts revoked/expiry/maxUses
 * atomically in the UPDATE's WHERE, so a concurrent revoke or a maxUses race
 * between the caller's validity check and this write can never be missed —
 * `claim.count === 0` means the token stopped being spendable a moment ago,
 * and throws so the caller's transaction (seat grant included) rolls back
 * whole. Auto-revokes once the cap is reached.
 *
 * Single source of this compare-and-set: shared by the public
 * `/api/team-invite/[token]/accept` route and the editor join-by-code door
 * (`lib/editor/org-applications.ts` `redeemTeamInviteCode`) so both spend a
 * link's uses under the exact same guard.
 */
export async function claimTeamInviteUse(
  tx: Prisma.TransactionClient,
  invite: { id: string; maxUses: number | null; useCount: number },
): Promise<void> {
  const claim = await tx.teamInvite.updateMany({
    where: {
      id: invite.id,
      revokedAt: null,
      ...(invite.maxUses != null ? { useCount: { lt: invite.maxUses } } : {}),
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    data: { useCount: { increment: 1 } },
  });
  if (claim.count === 0) throw new TeamInviteExhaustedError();
  if (invite.maxUses != null && invite.useCount + 1 >= invite.maxUses) {
    await tx.teamInvite.update({
      where: { id: invite.id },
      data: { revokedAt: new Date() },
    });
  }
}

interface TeamInviteRow {
  id: string;
  role: string;
  token: string;
  useCount: number;
  maxUses: number | null;
  expiresAt: Date | null;
  createdAt: Date;
}

function toSummary(row: TeamInviteRow): TeamInviteSummary {
  return {
    id: row.id,
    role: row.role,
    token: row.token,
    url: teamInviteUrl(row.token),
    useCount: row.useCount,
    maxUses: row.maxUses,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

const SUMMARY_SELECT = {
  id: true,
  role: true,
  token: true,
  useCount: true,
  maxUses: true,
  expiresAt: true,
  createdAt: true,
} as const;

export interface CreateOrRotateParams {
  orgId: string;
  role: TeamInviteRole;
  createdBy: string;
  /** Absolute expiry; null/undefined = never expires. */
  expiresAt?: Date | null;
  /** null/undefined = unlimited uses. */
  maxUses?: number | null;
}

/**
 * Create the org's shareable link for `role`, REVOKING any existing active
 * link for that (org, role) first so there is only ever one live link per
 * pair. Runs in a transaction so a concurrent double-generate can't leave two
 * active links (the loser's revoke still applies; both insert, but each next
 * read/rotate re-collapses to one — and accept only ever consumes a `valid`
 * token, so a brief overlap is harmless).
 */
export async function createOrRotateTeamInvite(
  params: CreateOrRotateParams,
): Promise<TeamInviteSummary> {
  const { orgId, role, createdBy } = params;
  const row = await prisma.$transaction(async (tx) => {
    await tx.teamInvite.updateMany({
      where: { brandId: orgId, role, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return tx.teamInvite.create({
      data: {
        brandId: orgId,
        role,
        token: generateInviteToken(),
        createdBy,
        expiresAt: params.expiresAt ?? null,
        maxUses: params.maxUses ?? null,
      },
      select: SUMMARY_SELECT,
    });
  });
  return toSummary(row);
}

/**
 * List the org's active (non-revoked) links, newest first. Expired/exhausted
 * rows are still returned so the UI can surface their state, but revoked rows
 * are dropped (they are permanently dead).
 */
export async function listTeamInvites(
  orgId: string,
): Promise<TeamInviteSummary[]> {
  const rows = await prisma.teamInvite.findMany({
    where: { brandId: orgId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: SUMMARY_SELECT,
  });
  return rows.map(toSummary);
}

/**
 * Revoke a link. Scoped by `orgId` so a guessed id from another org is a
 * no-op (IDOR guard) — mirrors lib/team/manage.ts. Returns true when a row
 * was actually revoked.
 */
export async function revokeTeamInvite(
  orgId: string,
  id: string,
): Promise<boolean> {
  const res = await prisma.teamInvite.updateMany({
    where: { id, brandId: orgId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return res.count > 0;
}
