/**
 * lib/discord/link-status.ts — WHAT `/settings?discord=<status>` MEANS.
 *
 * `app/api/oauth/discord/link/callback/route.ts` ends EVERY path — success and
 * all eight failures — with a redirect to `/settings?discord=<status>`. Until
 * this module existed nothing read that parameter, so a creator who finished
 * (or failed) the flow landed on an unchanged settings page and could not tell
 * a cancelled consent screen from a broken bot token from a saved link.
 *
 * ═══ WHY THE COPY LIVES HERE AND NOT IN THE CARD ═══════════════════════════
 * Two reasons. It is PURE — no react, no next/*, no prisma — so every sentence
 * is unit-testable without a DOM, and the "these nine must not read the same"
 * property is checkable mechanically rather than by eye. And the statuses are
 * produced by a ROUTE; keeping their meaning beside the other Discord domain
 * modules means a new redirect status has one obvious place to be described,
 * instead of being invented a second time in a component.
 *
 * ═══ THE DISTINCTION THAT MATTERS ══════════════════════════════════════════
 * `denied` and `not_configured` are the two the owner called out, and they are
 * opposites:
 *   - `denied`          — the CREATOR pressed Cancel on Discord's consent
 *                         screen. Nothing is wrong. Retrying works.
 *   - `not_configured`  — OUR Discord app credentials are absent. The creator
 *                         did nothing wrong and retrying CANNOT help; an
 *                         operator has to fix it.
 * So they differ in tone, in sentence, and STRUCTURALLY: `not_configured`
 * carries no retry affordance at all, because offering one would be a lie.
 * The same rule separates `already_linked` (retry only helps with a DIFFERENT
 * Discord account) from the transient network failures (plain retry).
 */

/**
 * Where a creator STARTS the identity link. Declared in this pure module (and
 * re-exported by `./auto-edit-gate`) precisely so a React component can import
 * it: `auto-edit-gate.ts` reaches prisma through `./membership`, and importing
 * that from a client component would pull the database client into the browser
 * bundle. One literal, two importers, no drift.
 */
export const DISCORD_LINK_START_PATH = "/api/oauth/discord/link";

/** Every value `app/api/oauth/discord/link/callback` can put in `?discord=`. */
export const DISCORD_LINK_STATUSES = [
  "linked",
  "already_linked",
  "denied",
  "invalid_state",
  "no_code",
  "not_configured",
  "exchange_failed",
  "identify_failed",
  "save_failed",
] as const;

export type DiscordLinkStatus = (typeof DISCORD_LINK_STATUSES)[number];

/** Visual weight. Maps to the semantic status tokens, never to a raw colour. */
export type DiscordLinkNoticeTone = "success" | "info" | "warning" | "danger";

export interface DiscordLinkNotice {
  readonly status: DiscordLinkStatus;
  readonly tone: DiscordLinkNoticeTone;
  /** Short sentence-case headline. */
  readonly title: string;
  /** One honest sentence (or two) the creator can act on. */
  readonly message: string;
  /**
   * Label for a CTA back into the link flow, or `null` when starting over
   * genuinely cannot help (already succeeded, or the fault is ours). A retry
   * button on an outcome retrying cannot fix is worse than no button.
   */
  readonly retryLabel: string | null;
}

/**
 * The query value, validated. Anything unknown (or absent, or an array) is
 * `null` — a hand-typed `?discord=lol` must render NOTHING rather than an
 * invented status, and an unrecognised value must never be echoed back into
 * the page.
 */
export function parseDiscordLinkStatus(
  raw: string | null | undefined,
): DiscordLinkStatus | null {
  if (typeof raw !== "string") return null;
  return (DISCORD_LINK_STATUSES as readonly string[]).includes(raw)
    ? (raw as DiscordLinkStatus)
    : null;
}

const NOTICES: Readonly<Record<DiscordLinkStatus, DiscordLinkNotice>> = {
  linked: {
    status: "linked",
    tone: "success",
    title: "Discord connected",
    message:
      "Your Discord account is connected. We only read your username — we never post as you.",
    retryLabel: null,
  },
  already_linked: {
    // NOT "you already linked this". The callback emits this ONLY when the
    // Discord account belongs to a DIFFERENT Ripple user (User.discordUserId
    // is @unique), so the fix is a different Discord account, not a retry.
    status: "already_linked",
    tone: "warning",
    title: "That Discord account belongs to another Ripple account",
    message:
      "Someone has already connected this Discord account here, so nothing was linked to " +
      "you. Disconnect it from that Ripple account first, or connect a different Discord " +
      "account.",
    retryLabel: "Use a different account",
  },
  denied: {
    // The creator pressed Cancel. Nothing is broken and nothing was saved.
    status: "denied",
    tone: "info",
    title: "Connection cancelled",
    message:
      "You cancelled on Discord's screen, so nothing was connected and nothing was shared. " +
      "You can start again whenever you like.",
    retryLabel: "Try again",
  },
  invalid_state: {
    status: "invalid_state",
    tone: "warning",
    title: "That link request expired",
    message:
      "A connection request is only valid for ten minutes and only for the session that " +
      "started it. Nothing was connected — start again from this page.",
    retryLabel: "Start again",
  },
  no_code: {
    status: "no_code",
    tone: "warning",
    title: "Discord sent us back without an authorisation code",
    message:
      "The trip back from Discord came home empty, so there was nothing to connect. " +
      "This is usually a one-off.",
    retryLabel: "Try again",
  },
  not_configured: {
    // OUR credentials are missing. Deliberately carries NO retry — see the
    // module docblock; a retry button here would blame the creator for an
    // operator problem and then fail identically.
    status: "not_configured",
    tone: "danger",
    title: "Discord connecting isn't switched on yet",
    message:
      "Our Discord app credentials aren't set up on this deployment, so the connection " +
      "can't be completed. Nothing you did, and trying again won't help — we're on it.",
    retryLabel: null,
  },
  exchange_failed: {
    status: "exchange_failed",
    tone: "danger",
    title: "We couldn't finish the handshake with Discord",
    message:
      "Discord accepted you but the exchange back to us failed, so nothing was connected. " +
      "Give it a moment and try again.",
    retryLabel: "Try again",
  },
  identify_failed: {
    status: "identify_failed",
    tone: "danger",
    title: "Discord didn't tell us who you are",
    message:
      "We asked Discord for your account id and didn't get a usable answer, so there was " +
      "nothing to save. Give it a moment and try again.",
    retryLabel: "Try again",
  },
  save_failed: {
    status: "save_failed",
    tone: "danger",
    title: "We couldn't save the connection",
    message:
      "Discord authorised you but we failed to write the connection on our side. Nothing " +
      "was linked, and nothing was left half-saved.",
    retryLabel: "Try again",
  },
};

/** The notice for a status. Total — every status has copy. */
export function describeDiscordLinkStatus(status: DiscordLinkStatus): DiscordLinkNotice {
  return NOTICES[status];
}

/** All nine notices, in redirect-status order. For tests and review harnesses. */
export function allDiscordLinkNotices(): readonly DiscordLinkNotice[] {
  return DISCORD_LINK_STATUSES.map((s) => NOTICES[s]);
}
