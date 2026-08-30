/**
 * lib/discord/auto-edit-gate.ts — AUTO-EDITING'S DISCORD *NUDGE*.
 *
 * ═══ TWO OWNER RULINGS, AND THE SECOND SUPERSEDES THE FIRST ════════════════
 *
 * 2026-08-14 — THE ORIGINAL RULING (SUPERSEDED, kept so nobody re-derives it):
 *   *"for autoediting the user must be in the discord server, add a check to
 *   see if theyre in there."*
 *   This module was built as a BLOCK. `lib/editor/requests.ts` 403'd
 *   `DISCORD_NOT_JOINED`, `POST /api/posts/batch-plan` refused the whole batch,
 *   and the composer disabled the auto-edit toggle.
 *
 * 2026-08-29 — THE CURRENT RULING (on a screenshot of the composer refusing to
 * send clips): *"auto editing shoudlnt need discord connection"*.
 *   Auto-editing NO LONGER REQUIRES DISCORD. A creator with no Discord link
 *   must be able to send clips to editors end to end, with nothing disabled
 *   and nothing refused. This module now answers a question — "is this creator
 *   in the Discord?" — that only ever drives an OPTIONAL nudge.
 *
 * ⛔ DO NOT RE-ADD A REFUSAL HERE. `assertAutoEditingAllowed` has no remaining
 * caller that may block, and its name is kept only because it is the published
 * contract of `GET /api/discord/auto-edit-gate` and of `useAutoEditGate`.
 *
 * ⛔ THIS SUPERSESSION DOES NOT REACH MONEY OR THE EDITOR SIDE. The PAYOUT gate
 * (`lib/editor/onboarding.ts`, the withdrawal path) still REQUIRES Discord by a
 * separate and still-current ruling (2026-08-29: `not_configured` is
 * indeterminate, work allowed, money blocked), and an editor still needs
 * Discord for their private channel — `components/editor/EditorOnboardingView`
 * keeps its Discord step. Those read `lib/discord/payout-gate.ts` and
 * `lib/discord/creator-join-gate.ts`, not this module.
 *
 * ═══ HOW A SURFACE CONSUMES THIS ═══════════════════════════════════════════
 * This module is deliberately self-contained: it imports nothing from
 * `lib/editor/*`, `components/posts/composer/*` or `app/api/editing/*`. The
 * whole contract is:
 *
 *     import { assertAutoEditingAllowed } from "@/lib/discord/auto-edit-gate";
 *
 *     const gate = await assertAutoEditingAllowed(userId);
 *     // render `gate` when `!gate.allowed && gate.userActionable`. NEVER
 *     // refuse, disable or 403 on it.
 *
 * `gate` is already the client payload: `{ allowed, reason, message, joinUrl,
 * actionLabel, retryAfterSeconds? }`. The composer renders `message` and links
 * `joinUrl` verbatim.
 *
 * ═══ THE COPY IS AN INVITATION, NOT A CONDITION ════════════════════════════
 * `allowed` is true for EXACTLY ONE reason: Discord affirmatively confirmed the
 * linked account is in the guild. Every other outcome is `allowed: false` — but
 * NOT ONE of the sentences below may say auto-editing is unavailable, off, or
 * waiting on anything, because it is not. `userActionable` still splits "you
 * can join" from "our bot fell over"; surfaces show the first and stay silent
 * on the second (a support ticket is not a nudge).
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
 * creator for an outage, none imply the check succeeded when it did not, and
 * since 2026-08-29 NONE of them may claim auto-editing is blocked, off or
 * conditional. The only thing joining buys is the private channel with the
 * editor who is cutting your videos.
 */
function describe(check: MembershipCheck): {
  message: string;
  actionLabel: string;
  userActionable: boolean;
} {
  switch (check.reason) {
    case "member":
      return {
        message: "You're in the Ripple Discord, so your private editing channel is there.",
        actionLabel: "Open Discord",
        userActionable: false,
      };
    case "not_linked":
      return {
        message:
          "Optional: connect your Discord and we'll open a private channel with the " +
          "editor cutting your videos. Takes a few seconds and we only read your " +
          "username. Auto-editing works either way.",
        actionLabel: "Connect Discord",
        userActionable: true,
      };
    case "not_in_guild":
      return {
        message:
          "Optional: join the Ripple Discord with the account you connected and we'll " +
          "open a private channel with the editor cutting your videos. Auto-editing " +
          "works either way.",
        actionLabel: "Join the Discord",
        userActionable: true,
      };
    case "not_configured":
      return {
        message:
          "Our Discord isn't switched on for this deployment yet, so there's nothing " +
          "to join right now. Nothing you did, and auto-editing is unaffected.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "bot_misconfigured":
      return {
        message:
          "We couldn't check your Discord membership: our Discord bot is " +
          "misconfigured. This is on us, not you, and auto-editing is unaffected.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "rate_limited":
      return {
        message:
          "Discord is rate limiting us right now, so we can't confirm your membership. " +
          "Try again in a moment. Auto-editing is unaffected.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    default:
      return {
        message:
          "We couldn't reach Discord to confirm your membership. Try again in a " +
          "moment. Auto-editing is unaffected.",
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
 * THE membership read for any auto-editing surface. Never throws: an unexpected
 * error resolves to a closed gate with the honest "couldn't reach Discord"
 * message, because a rejected promise on this path would become a 500 in the
 * composer.
 *
 * ⛔ ITS ANSWER MAY NOT REFUSE ANYTHING (owner, 2026-08-29). Read it to decide
 * whether to show a join nudge; never to 403, disable a control, or skip work.
 */
export async function assertAutoEditingAllowed(userId: string): Promise<AutoEditGateResult> {
  try {
    return toGateResult(await checkDiscordMembershipForUser(userId));
  } catch {
    return toGateResult({ member: false, reason: "unreachable" });
  }
}
