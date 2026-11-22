/**
 * Sessionless magic-link authentication for the UGC Portfolio Maker.
 *
 * A creator never has an account. Identity is proven by possession of a raw
 * token sent to the email on the brief. Only the sha256 hash of the token is
 * ever stored — the raw token lives only in the emailed URL.
 *
 * Tokens expire after 30 days. `STATUS` links are read-only; `MANAGE` links
 * authorize mutations (checkout, regenerate, custom domain).
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { PortfolioMagicLinkPurpose } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isShutDown } from "@/lib/shutdown";

/** 30 days, in milliseconds. */
export const MAGIC_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Hash a raw token with sha256. The hash is what we store and look up by. */
export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/** Generate a cryptographically random 32-byte token, hex-encoded. */
export function generateRawToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * A raw token is exactly 64 lowercase-hex chars (32 random bytes). Validating
 * the shape *before* hashing/DB work lets a public endpoint reject junk tokens
 * cheaply — it never burns CPU hashing an attacker-supplied megabyte string.
 */
const RAW_TOKEN_RE = /^[a-f0-9]{64}$/i;

/** Whether a value has the exact shape of a generated raw token. */
export function isWellFormedToken(rawToken: unknown): rawToken is string {
  return typeof rawToken === "string" && RAW_TOKEN_RE.test(rawToken);
}

export interface CreatedMagicLink {
  /** The raw token — include in the emailed URL, never persist it. */
  rawToken: string;
  /** Row id of the persisted link. */
  id: string;
  expiresAt: Date;
}

/**
 * Create a magic link for a portfolio. Returns the raw token (caller emails
 * it) and the persisted row id.
 */
export async function createMagicLink(params: {
  portfolioId: string;
  email: string;
  purpose: PortfolioMagicLinkPurpose;
}): Promise<CreatedMagicLink> {
  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

  const row = await prisma.portfolioMagicLink.create({
    data: {
      portfolioId: params.portfolioId,
      email: params.email.toLowerCase(),
      tokenHash,
      purpose: params.purpose,
      expiresAt,
    },
  });

  return { rawToken, id: row.id, expiresAt };
}

export interface VerifiedMagicLink {
  portfolioId: string;
  email: string;
  purpose: PortfolioMagicLinkPurpose;
  linkId: string;
}

/**
 * Verify a raw token. Returns the link context when valid, or `null` when the
 * token is unknown, expired, or revoked.
 *
 * Side effect: updates `lastUsedAt` on a successful verification so the admin
 * can see link activity. The link is NOT consumed (multi-use within TTL) —
 * the status page must be re-openable.
 */
export async function verifyMagicLink(
  rawToken: string,
): Promise<VerifiedMagicLink | null> {
  // Reject anything that is not the exact generated token shape before doing
  // any hashing or DB work — cheap guard against CPU-exhaustion via huge input.
  if (!isWellFormedToken(rawToken)) return null;
  // Shutdown mode (lib/shutdown.ts): a magic link is a sessionless login, so
  // every /api/portfolio token route reads it as an invalid link.
  if (await isShutDown()) return null;

  const tokenHash = hashToken(rawToken);
  const link = await prisma.portfolioMagicLink.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      portfolioId: true,
      email: true,
      purpose: true,
      expiresAt: true,
      tokenHash: true,
    },
  });

  if (!link) return null;

  // Constant-time compare as defense in depth (findUnique already matched the
  // hash, but this guards against any future non-unique lookup path).
  const expected = Buffer.from(link.tokenHash, "hex");
  const actual = Buffer.from(tokenHash, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return null;
  }

  if (link.expiresAt.getTime() < Date.now()) return null;

  await prisma.portfolioMagicLink
    .update({
      where: { id: link.id },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => {
      /* lastUsedAt is best-effort telemetry — never fail verification on it */
    });

  return {
    portfolioId: link.portfolioId,
    email: link.email,
    purpose: link.purpose,
    linkId: link.id,
  };
}

/**
 * Verify a token AND require it to authorize mutations. Returns null for
 * `STATUS`-only links.
 */
export async function verifyManageLink(
  rawToken: string,
): Promise<VerifiedMagicLink | null> {
  const verified = await verifyMagicLink(rawToken);
  if (!verified || verified.purpose !== "MANAGE") return null;
  return verified;
}

/** Build the status-page URL for an emailed magic link. */
export function buildStatusUrl(rawToken: string): string {
  const base = process.env.NEXTAUTH_URL ?? "https://rippleugc.com";
  return `${base}/portfolio-maker/status?token=${encodeURIComponent(rawToken)}`;
}
