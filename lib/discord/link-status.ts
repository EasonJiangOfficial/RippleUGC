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
 * `denied` and `not_configured` are opposites:
 *   - `denied`          — the USER pressed Cancel on Discord's consent screen.
 *                         Nothing is wrong. Retrying works.
 *   - `not_configured`  — OUR Discord app credentials are absent. The user did
 *                         nothing wrong and retrying CANNOT help; an operator
 *                         has to fix it.
 * So they differ in tone, in sentence, and STRUCTURALLY: `not_configured`
 * carries no retry affordance at all, because offering one would be a lie.
 * The same rule separates `already_linked` (retry only helps with a DIFFERENT
 * Discord account) from the transient network failures (plain retry).
 *
 * ═══ COPY RULES ════════════════════════════════════════════════════════════
 * No em dashes in any user-facing string, and no protocol jargon. "authorization
 * code" and "handshake" both appeared in the first draft and both were rewritten:
 * a person who cancelled a Discord screen does not know what an OAuth code
 * exchange is, and does not need to.
 */

/**
 * Where a user STARTS the identity link. Declared in this pure module precisely
 * so a client component can import it without pulling a server-only module (and
 * therefore the prisma client) into the browser bundle. One literal, two
 * importers, no drift.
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

/** Visual weight. Maps to the semantic status tokens, never to a raw color. */
export type DiscordLinkNoticeTone = "success" | "info" | "warning" | "danger";

export interface DiscordLinkNotice {
  readonly status: DiscordLinkStatus;
  readonly tone: DiscordLinkNoticeTone;
  /** Short sentence-case headline. */
  readonly title: string;
  /** One honest sentence (or two) the user can act on. */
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
 * invented status, and an unrecognized value must never be echoed back into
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
    // ⚠️ THE "AND WHAT IT DOES NOT DO" HALF IS THE POINT, not padding. Owner,
    // 2026-08-24: "I connected my discord but it didnt do anything, it didnt
    // set my status, create a new private chat support chat for me". Nothing
    // was broken. Connecting records your Discord account id so a slash
    // command can resolve to your Ripple account; the private support and
    // editing channels come from the guild sweep
    // (lib/discord/provisioning.ts) once you are a MEMBER OF THE SERVER, and
    // that is a different act from pressing this button. A success message
    // that only lists what we store leaves the reader to guess which of the
    // two they just did, and the guess they made was "it is broken".
    message:
      "Your Discord account is connected, so the Ripple bot knows who you are when you use /remind and /note. It does not open your private channels. Those are created for you after you join the Ripple server, and they can take a few minutes to appear. We only keep your Discord account id. We never post as you, and we do not store a Discord token.",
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
      "This Discord account is already connected to a different Ripple account, so nothing was connected to you. Disconnect it from that Ripple account first, or connect a different Discord account.",
    retryLabel: "Use a different account",
  },
  denied: {
    // The user pressed Cancel. Nothing is broken and nothing was saved.
    status: "denied",
    tone: "info",
    title: "Connection cancelled",
    message:
      "You pressed Cancel on Discord's screen, so nothing was connected and nothing was shared. You can start again whenever you like.",
    retryLabel: "Try again",
  },
  invalid_state: {
    status: "invalid_state",
    tone: "warning",
    title: "That connect request expired",
    message:
      "A connect request lasts ten minutes, and only works in the browser and account that started it. Nothing was connected. Start again from this page.",
    retryLabel: "Start again",
  },
  no_code: {
    // Was "Discord sent us back without an authorisation code". Rewritten:
    // nobody outside this file knows what an authorization code is.
    status: "no_code",
    tone: "warning",
    title: "Discord sent you back empty handed",
    message:
      "Discord did not send the one time code we need, so there was nothing to connect. This is usually a one off.",
    retryLabel: "Try again",
  },
  not_configured: {
    // OUR credentials are missing. Deliberately carries NO retry — see the
    // module docblock; a retry button here would blame the user for an
    // operator problem and then fail identically.
    status: "not_configured",
    tone: "danger",
    title: "Discord connecting is not switched on yet",
    message:
      "This site does not have its Discord app set up, so the connection cannot finish. You did nothing wrong, and trying again will not help. We are on it.",
    retryLabel: null,
  },
  exchange_failed: {
    // Was "we couldn't finish the handshake with Discord". "Handshake" is
    // jargon; the user only needs to know Discord said yes and we still failed.
    status: "exchange_failed",
    tone: "danger",
    title: "We could not finish with Discord",
    message:
      "Discord approved you, but the last step back to us failed, so nothing was connected. Give it a moment and try again.",
    retryLabel: "Try again",
  },
  identify_failed: {
    status: "identify_failed",
    tone: "danger",
    title: "Discord did not tell us who you are",
    message:
      "We asked Discord which account you are and did not get an answer we could use, so there was nothing to save. Give it a moment and try again.",
    retryLabel: "Try again",
  },
  save_failed: {
    status: "save_failed",
    tone: "danger",
    title: "We could not save the connection",
    message:
      "Discord approved you, but we failed to write it down on our side. Nothing was connected, and nothing was left half saved.",
    retryLabel: "Try again",
  },
};

/** The notice for a status. Total — every status has copy. */
export function describeDiscordLinkStatus(
  status: DiscordLinkStatus,
): DiscordLinkNotice {
  return NOTICES[status];
}

/** All nine notices, in redirect-status order. For tests and review harnesses. */
export function allDiscordLinkNotices(): readonly DiscordLinkNotice[] {
  return DISCORD_LINK_STATUSES.map((s) => NOTICES[s]);
}
