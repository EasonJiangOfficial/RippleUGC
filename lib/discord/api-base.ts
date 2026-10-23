/**
 * lib/discord/api-base.ts — THE ONE PLACE THE DISCORD API BASE IS DECIDED.
 *
 * ═══ WHY THIS FILE EXISTS ══════════════════════════════════════════════════
 * The base URL was written out TWICE — `lib/discord/rest.ts` and
 * `lib/messaging/discord.ts` — and the QA campaign's isolation review named
 * that as a live hazard in exactly those words: "Discord hardcodes its API base
 * TWICE … so stubbing one leaves the other live". Two constants means a sealed
 * QA environment can redirect the provisioning calls and still post real
 * messages into the real guild from the messaging provider, which is the worse
 * half of the pair.
 *
 * So the value is derived ONCE, here, and both modules import it.
 *
 * ═══ THE DEFAULT NEVER CHANGES ═════════════════════════════════════════════
 * `DISCORD_API_BASE` is unset in every real deployment, so this resolves to
 * `https://discord.com/api/v10` — byte-for-byte what both constants held
 * before. Blank and whitespace-only are treated as UNSET, not as an empty base
 * (the same absent/blank rule `missingHandoffSheetEnvVars` applies), because a
 * half-configured environment producing `"/channels/…"` as a URL is the shape
 * that fails somewhere far away from the cause.
 *
 * Guarded by `lib/discord/__tests__/api-base.test.ts`, which asserts the
 * default is unchanged AND that a blank value cannot displace it.
 *
 * ⛔ This is a TEST-ISOLATION seam, not a feature. Nothing in the product may
 * set it, and setting it in production points every Discord call at whatever
 * host is named.
 */

/** Discord's real HTTP API base. The default, and the only value in production. */
export const DISCORD_API_DEFAULT_BASE = "https://discord.com/api/v10";

/**
 * The base every Discord REST call is built on. Read at call time, never
 * cached, so a test can point it at a stub without a module reset.
 */
export function discordApiBase(): string {
  const raw = process.env.DISCORD_API_BASE;
  if (typeof raw !== "string") return DISCORD_API_DEFAULT_BASE;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : DISCORD_API_DEFAULT_BASE;
}
