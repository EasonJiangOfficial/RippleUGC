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
