/**
 * lib/discord/env.ts — THE DISCORD ENV THE PRODUCT ALREADY READS.
 *
 * This is not a new Discord product. It names the variables the webhook route,
 * community-config, and slash-command staff allowlist already consume, and
 * answers three questions those callers used to re-derive by hand:
 *   1. is this a prod-like runtime?
 *   2. is DISCORD_PUBLIC_KEY a usable Ed25519 hex key?
 *   3. which required names are missing or unusable right now?
 *
 * Fail closed: a missing or malformed webhook key never verifies. In a
 * prod-like runtime a missing required var is a configuration failure, not
 * "cannot tell". Local and test may omit Discord entirely — that is expected.
 *
 * PRISMA-FREE / FETCH-FREE / next-FREE: process.env only, so the Next app and
 * the Railway worker can both import it.
 */
import { isSnowflake } from "./community-config";

/** The interactions webhook verifies every Discord POST against this key. */
export const DISCORD_WEBHOOK_ENV = "DISCORD_PUBLIC_KEY";

/**
 * Required in a prod-like runtime. Local/test may leave them blank.
 *
 * These are the names whose absence silently breaks a live feature the
 * product already ships: inbound interactions (public key), membership /
 * provisioning / messaging (bot token), and "our" guild (community guild id).
 * Optional labels (invite URL, owner alert, editor role) stay optional.
 */
export const DISCORD_REQUIRED_ENV_VARS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_COMMUNITY_GUILD_ID",
] as const;

/** Ed25519 public key as 32 bytes = 64 hex chars. Discord Developer Portal format. */
const PUBLIC_KEY_HEX = /^[0-9a-fA-F]{64}$/;

/** Absent, empty and whitespace-only are all "not configured". */
function readTrimmed(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Production and preview must have the required Discord env. Local, test, and
 * Vercel `development` may not — a laptop without Discord credentials is the
 * normal shape, not an outage.
 *
 * VERCEL_ENV wins when set (a `next start` preview is still NODE_ENV=production
 * while VERCEL_ENV=preview). Railway workers have no VERCEL_ENV, so
 * NODE_ENV=production is the prod-like signal there.
 */
export function isProdLikeDiscordRuntime(): boolean {
  const vercel = readTrimmed("VERCEL_ENV");
  if (vercel === "production" || vercel === "preview") return true;
  if (vercel === "development") return false;
  return readTrimmed("NODE_ENV") === "production";
}

export type DiscordWebhookKeyLookup =
  | { readonly ok: true; readonly key: string }
  | { readonly ok: false; readonly reason: "missing" | "malformed" };

/**
 * Resolve the interactions public key, or say why it cannot be used.
 * Never throws, never guesses. A non-hex or wrong-length value is malformed
 * rather than passed into WebCrypto as a "key".
 */
export function getDiscordWebhookPublicKey(): DiscordWebhookKeyLookup {
  const raw = readTrimmed(DISCORD_WEBHOOK_ENV);
  if (raw === null) return { ok: false, reason: "missing" };
  if (!PUBLIC_KEY_HEX.test(raw)) return { ok: false, reason: "malformed" };
  return { ok: true, key: raw };
}

/**
 * Names (fixed order) of required Discord env that are missing or unusable.
 * A malformed public key and a non-snowflake guild id count as missing —
 * both would fail closed at the call site anyway, and reporting the name
 * is what an operator can act on.
 */
export function missingRequiredDiscordEnvVars(): string[] {
  const missing: string[] = [];
  if (readTrimmed("DISCORD_BOT_TOKEN") === null) {
    missing.push("DISCORD_BOT_TOKEN");
  }
  if (!getDiscordWebhookPublicKey().ok) {
    missing.push("DISCORD_PUBLIC_KEY");
  }
  const guildId = readTrimmed("DISCORD_COMMUNITY_GUILD_ID");
  if (guildId === null || !isSnowflake(guildId)) {
    missing.push("DISCORD_COMMUNITY_GUILD_ID");
  }
  return missing;
}
