/**
 * lib/discord/payout-gate.ts — "MAY THIS EDITOR BE PAID?", the Discord half.
 *
 * Owner, 2026-08-14, verbatim: *"the editor should be forced to join the
 * discord … only if theyre on the discord they should be able to be paid out"*.
 *
 * ═══ THIS IS NOT A SECOND MEMBERSHIP CHECK ═════════════════════════════════
 * There is exactly ONE membership check in this repo —
 * `checkDiscordMembershipForUser` (./membership) — and this module calls it.
 * What lives here is only the COPY and the yes/no, because the auto-editing
 * gate's copy is about auto-editing ("Auto-editing is available.") and reading
 * that on a payout screen would be a bug, not a saving. Same check, same
 * reasons, same fail-closed rule; a different sentence.
 *
 * ═══ FAIL CLOSED, AND NEVER ACCUSE ═════════════════════════════════════════
 * `allowed` is true for EXACTLY ONE reason: Discord affirmatively confirmed the
 * linked account is in the guild. Everything else refuses.
 *
 * But refusing is not the same as blaming, and on a MONEY screen the difference
 * is the whole point. "You are not in our Discord" told to an editor who IS in
 * it — because DISCORD_BOT_TOKEN is unset on this deployment, or Discord 500'd —
 * is a false accusation attached to their pay. So the reason is carried through
 * verbatim and `userActionable` says which kind of block it is:
 *
 *   not_linked / not_in_guild  → the EDITOR can fix it. Say what to do.
 *   not_configured / bot_misconfigured / rate_limited / unreachable
 *                              → WE cannot check. Say that, and say it is ours.
 *
 * The caller (`lib/editor/withdrawal.ts`) turns both into the SAME refusal code
 * — the money is equally not requestable either way — and uses this payload to
 * choose the sentence. That mirrors `NO_TAX_FORM`, which is likewise one code
 * with two messages behind it.
 *
 * PRISMA + FETCH, NO next/*: importable by the app and the Railway worker.
 */
import { discordEditorInviteUrl } from "./community-config";
import {
  checkDiscordMembershipForUser,
  type MembershipCheck,
  type MembershipReason,
} from "./membership";

export interface EditorPayoutDiscordGate {
  /** True ONLY on a confirmed guild membership. */
  readonly allowed: boolean;
  /** Verbatim from the membership check, so callers can branch precisely. */
  readonly reason: MembershipReason;
  /** One honest sentence, safe to render straight to the editor. */
  readonly message: string;
  /**
   * Always present, so the surface can keep a "Join the Discord" link.
   *
   * ⚠️ THE **EDITOR** INVITE, not the community one. This gate's audience is
   * exactly one kind of person — an editor — so the link is chosen here, once,
   * rather than by each surface. The community invite grants UGC Creator on
   * join; sending an editor through it lands them with the wrong role until the
   * provisioning sweep corrects it, and never at all if they do not link
   * Discord. See `discordEditorInviteUrl` in ./community-config.
   */
  readonly joinUrl: string;
  readonly actionLabel: string;
  /**
   * TRUE  = the editor is blocked by something the editor can fix.
   * FALSE = we could not check. NOT the same statement, and the difference is
   *         what stops a missing bot token from reading as an accusation.
   */
  readonly userActionable: boolean;
}

/** Copy per outcome. None of these blames an editor for our outage. */
function describe(reason: MembershipReason): {
  message: string;
  actionLabel: string;
  userActionable: boolean;
} {
  switch (reason) {
    case "member":
      return {
        message: "You're in the Ripple Discord, so withdrawals are open to you.",
        actionLabel: "Open Discord",
        userActionable: false,
      };
    case "not_linked":
      return {
        message:
          "Connect your Discord account before requesting a withdrawal. We pay " +
          "editors who are in the Ripple Discord, and connecting takes a few " +
          "seconds, and we only read your username.",
        actionLabel: "Connect Discord",
        userActionable: true,
      };
    case "not_in_guild":
      return {
        message:
          "Join the Ripple Discord with the account you connected, then request " +
          "your withdrawal. Your balance is safe and is waiting for you.",
        actionLabel: "Join the Discord",
        userActionable: true,
      };
    case "not_configured":
      return {
        message:
          "Withdrawals are temporarily unavailable: the Discord check isn't set " +
          "up on our side yet. Nothing you did, your balance is untouched, and " +
          "we're on it.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "bot_misconfigured":
      return {
        message:
          "We couldn't check your Discord membership because our own Discord bot " +
          "is misconfigured. This is on us, not you. Your balance is untouched; " +
          "try again once we've fixed it.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    case "rate_limited":
      return {
        message:
          "Discord is rate limiting us, so we can't confirm your membership right " +
          "now. Try again in a moment. Nothing is wrong with your balance.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
    default:
      return {
        message:
          "We couldn't reach Discord to confirm your membership, so we can't open " +
          "the withdrawal yet. Try again in a moment. Your balance is untouched.",
        actionLabel: "Join the Discord",
        userActionable: false,
      };
  }
}

/** Turn a raw membership answer into the payout-gate payload. PURE. */
export function toEditorPayoutGate(check: MembershipCheck): EditorPayoutDiscordGate {
  const copy = describe(check.reason);
  return {
    allowed: check.member === true && check.reason === "member",
    reason: check.reason,
    message: copy.message,
    joinUrl: discordEditorInviteUrl(),
    actionLabel: copy.actionLabel,
    userActionable: copy.userActionable,
  };
}

/**
 * THE call for any surface that decides whether an editor may be paid.
 *
 * NEVER THROWS: a rejected promise here would 500 the payout screen, and an
 * editor staring at a 500 on the page that holds their money is the second-worst
 * outcome after paying the wrong person. An unexpected error resolves to a
 * CLOSED gate carrying the honest "couldn't reach Discord" sentence.
 */
export async function assertEditorPayoutAllowed(
  userId: string,
): Promise<EditorPayoutDiscordGate> {
  try {
    return toEditorPayoutGate(await checkDiscordMembershipForUser(userId));
  } catch {
    return toEditorPayoutGate({ member: false, reason: "unreachable" });
  }
}
