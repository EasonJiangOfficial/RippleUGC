/**
 * lib/discord/auto-edit-gate.ts — THE INTEGRATION POINT FOR AUTO-EDITING.
 *
 * Owner ask, verbatim: "for autoediting the user must be in the discord
 * server, add a check to see if theyre in there."
 *
 * ═══ HOW ANOTHER LANE CONSUMES THIS ════════════════════════════════════════
 * This module is deliberately self-contained: it imports nothing from
 * `lib/editor/*`, `components/posts/composer/*` or `app/api/editing/*`, and
 * nothing there needs to change shape to use it. The whole contract is:
 *
 *     import { assertAutoEditingAllowed } from "@/lib/discord/auto-edit-gate";
 *
 *     const gate = await assertAutoEditingAllowed(userId);
 *     if (!gate.allowed) {
 *       return NextResponse.json(gate, { status: 200 });
 *     }
 *
 * `gate` is already the client payload: `{ allowed, reason, message, joinUrl,
 * actionLabel, retryAfterSeconds? }`. The composer can render `message` and
 * link `joinUrl` verbatim.
 *
 * ═══ FAIL CLOSED FOR THE GATE, FAIL GRACEFUL FOR THE HUMAN ═════════════════
 * `allowed` is true for EXACTLY ONE reason: Discord affirmatively confirmed
 * the linked account is in the guild. Unlinked, not joined, unconfigured,
 * mis-permissioned bot, rate limited, Discord down — all `allowed: false`.
 *
 * But every one of those also carries an honest sentence and a join link. The
 * two failure modes this exists to prevent are (a) auto-editing quietly
 * turning itself on because a lookup errored, and (b) a creator staring at a
 * 500 or at a toggle that does nothing. "We couldn't reach Discord — try again
 * in a moment" is a different sentence from "join the server first", and a
 * creator who HAS joined must never be told they haven't.
 */
import { discordCommunityInviteUrl } from "./community-config";
import { checkDiscordMembershipForUser, type MembershipCheck, type MembershipReason } from "./membership";

export interface AutoEditGateResult {
  /** True ONLY on a confirmed guild membership. */
  readonly allowed: boolean;
  /** Machine-readable outcome — mirrors MembershipReason so callers can branch. */
  readonly reason: MembershipReason;
  /** One honest sentence, safe to render directly to the creator. */
  readonly message: string;
  /** Always present, even on success — the composer can keep a "Discord" link. */
  readonly joinUrl: string;
  /** Suggested CTA label for `joinUrl`. */
  readonly actionLabel: string;
  /** Set when reason === "rate_limited"; seconds, rounded up. */
  readonly retryAfterSeconds?: number;
  /**
   * True when the block is something the CREATOR can fix (link/join) rather
   * than something only an operator can (bad token, Discord outage). Lets the
   * UI choose between "Join the Discord" and "Try again shortly" without
   * re-deriving it from `reason`.
   */
  readonly userActionable: boolean;
}

/**
 * The path a creator visits to link their Discord account (identify-only).
 *
 * Re-exported from the CLIENT-SAFE `./link-status` rather than declared here:
 * this module reaches prisma through `./membership`, so a React component that
 * needed the path would drag the database client into the browser bundle. One
 * literal, two importers, no drift.
 */
export { DISCORD_LINK_START_PATH as DISCORD_LINK_PATH } from "./link-status";

/**
 * Copy per outcome. Written to be true in every case — none of these blame the
 * creator for an outage, and none of them imply the check succeeded when it
 * did not.
 */
function describe(check: MembershipCheck): {
  message: string;
  actionLabel: string;
  userActionable: boolean;
} {
  switch (check.reason) {
    case "member":
      return {
        message: "You're in the Ripple Discord — auto-editing is available.",
        actionLabel: "Open Discord",
        userActionable: false,
      };
    case "not_linked":
      return {
        message:
          "Auto-editing is for members of the Ripple Discord. Connect your Discord " +
          "account to turn it on — it takes a few seconds and we only read your username.",
        actionLabel: "Connect Discord",
        userActionable: true,
      };
    case "not_in_guild":
      return {
        message:
          "Auto-editing is for members of the Ripple Discord. Join the server with " +
          "the account you connected and it'll unlock.",
        actionLabel: "Join the Discord",
        userActionable: true,
      };
    case "not_configured":
      return {
        message:
          "Auto-editing is temporarily unavailable — the Discord connection isn't set " +
          "up on our side yet. Nothing you did; we're on it.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "bot_misconfigured":
      return {
        message:
          "We couldn't verify your Discord membership — our Discord bot is " +
          "misconfigured. This is on us, not you; auto-editing stays off until it's fixed.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "rate_limited":
      return {
        message:
          "Discord is rate limiting us right now, so we can't confirm your membership. " +
          "Try again in a moment — auto-editing stays off until we can check.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    default:
      return {
        message:
          "We couldn't reach Discord to confirm your membership, so auto-editing is " +
          "off for now. Try again in a moment.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
  }
}

/** Turn a raw membership answer into the gate payload. Pure — unit-testable. */
export function toGateResult(check: MembershipCheck): AutoEditGateResult {
  const copy = describe(check);
  return {
    allowed: check.member === true && check.reason === "member",
    reason: check.reason,
    message: copy.message,
    joinUrl: discordCommunityInviteUrl(),
    actionLabel: copy.actionLabel,
    userActionable: copy.userActionable,
    ...(check.retryAfterMs !== undefined
      ? { retryAfterSeconds: Math.ceil(check.retryAfterMs / 1000) }
      : {}),
  };
}

/**
 * THE call site for any surface that turns auto-editing on. Never throws:
 * an unexpected error resolves to a closed gate with the honest "couldn't
 * reach Discord" message, because a rejected promise on this path would become
 * a 500 in the composer.
 */
export async function assertAutoEditingAllowed(userId: string): Promise<AutoEditGateResult> {
  try {
    return toGateResult(await checkDiscordMembershipForUser(userId));
  } catch {
    return toGateResult({ member: false, reason: "unreachable" });
  }
}
