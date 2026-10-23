/**
 * lib/discord/support-link.ts — WHERE DOES "GET HELP" ACTUALLY SEND SOMEONE?
 *
 * Owner, 2026-08-15: *"most communication will happen in the discord private
 * chat of the user for support"*. So `/support` is NOT a ticket form. Its one
 * job, after the FAQs, is to put the creator in the right Discord room in a
 * single click — and the right room is different depending on how far along
 * they are:
 *
 *   NOT LINKED              → the per-user OAuth link flow, plus the server
 *                             invite. Both, because they are two different
 *                             things: linking tells us WHICH Discord account is
 *                             theirs (which is what makes the provisioning
 *                             sweep create their private channel), and joining
 *                             the guild is what makes the channel reachable.
 *                             Offering only one leaves the other undone.
 *   LINKED, CHANNEL KNOWN   → a deep link straight into their own private
 *                             support channel.
 *   LINKED, NO CHANNEL YET  → the server invite. The sweep may not have run,
 *                             or the deployment may not have the guild
 *                             configured at all. Never a dead link, never a
 *                             `discord.com/channels/null/null`.
 *
 * ⚠️ THE INVITE IS READ, NEVER TYPED. `discordCommunityInviteUrl()` is the one
 * source of truth (env override → the documented default). A second literal in
 * this file is exactly the bug community-config.ts spent a docblock on: the
 * previous invite was dead for weeks and every new creator hit it.
 *
 * ⚠️ AND WHICH INVITE IS THE CALLER'S CALL. `/support` is reached by creators
 * AND by editors, and the two invites grant DIFFERENT ROLES on join. This
 * module cannot tell them apart — it is pure and takes no session — so it does
 * not try: the caller resolves the audience server-side and passes the link.
 * The default keeps the community invite, so every existing caller is
 * unchanged.
 *
 * PURE + PRISMA-FREE: state comes in as a plain object so every branch is
 * asserted directly (`lib/discord/__tests__/support-link.test.ts`).
 */
import { discordCommunityInviteUrl } from "@/lib/discord/community-config";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";

/** What `/support` knows about this viewer's Discord, resolved server-side. */
export interface SupportDiscordState {
  /** `User.discordUserId` is set — we know which Discord account is theirs. */
  readonly linked: boolean;
  /** Guild of their provisioned support channel, from the provision row. */
  readonly guildId: string | null;
  /** `DiscordMemberProvision.supportChannelId`, when the sweep has run. */
  readonly supportChannelId: string | null;
  /**
   * `false` = nobody is signed in. Optional so every existing caller means
   * "signed in", which is the only state the app shell can reach; `/support`
   * is the one page that also answers a signed-out visitor.
   */
  readonly signedIn?: boolean;
}

export type SupportActionKind = "channel" | "server" | "link" | "signin";

/** Where a signed-out visitor goes to sign in, then lands back on /support. */
export const SUPPORT_SIGN_IN_PATH = "/login?callbackUrl=%2Fsupport";

export interface SupportAction {
  readonly kind: SupportActionKind;
  readonly href: string;
  readonly label: string;
  /** Opens Discord itself (new tab) rather than staying inside the app. */
  readonly external: boolean;
}

export interface SupportDestination {
  /** The one obvious next step. Always present. */
  readonly primary: SupportAction;
  /** A second step that is genuinely also needed, or null. */
  readonly secondary: SupportAction | null;
  /** One sentence of plain-English context for the pair. */
  readonly explainer: string;
}

/** `https://discord.com/channels/<guild>/<channel>` — Discord's own deep link. */
export function discordChannelUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

/**
 * `inviteUrl`:
 *   - omitted      → the community invite (unchanged for existing callers).
 *   - a string     → that invite (editors pass the editor invite).
 *   - `null`       → NO public invite. This is what `/support` passes for a
 *                    creator: the Connect flow already joins them to the
 *                    guild, and a bare invite joins them WITHOUT telling Ripple
 *                    who they are, so the sweep cannot find or channel them.
 */
export function resolveSupportDestination(
  state: SupportDiscordState,
  inviteUrl: string | null = discordCommunityInviteUrl(),
): SupportDestination {
  const invite = inviteUrl;

  if (state.signedIn === false) {
    return {
      primary: {
        kind: "signin",
        href: SUPPORT_SIGN_IN_PATH,
        label: "Sign in to join the Ripple Discord",
        external: false,
      },
      secondary: null,
      explainer:
        "Sign in, then connect your Discord account. We open a private channel for you in the Ripple server. That is where we answer you.",
    };
  }

  // ONE BUTTON PER STATE — these are sequential steps, not a choice.
  //
  // This branch used to offer "Join the Ripple server" alongside "Connect
  // Discord", and the second button quietly broke the promise in the explainer.
  // Joining without linking means Ripple never learns WHICH Discord account is
  // yours, so it cannot find you in the guild, no private channel is opened,
  // and nothing says why. The user did the thing the page offered and got a
  // worse outcome than if they had ignored it.
  //
  // Connecting is the only next step that leads anywhere. The invite is not
  // lost: once linked, the very next state below hands it over with "Open
  // Discord". Owner, 2026-08-16: *"whys there 2 options for discord it should
  // just to join, whys there a connect thing"* — the confusion is the report.
  if (!state.linked) {
    return {
      primary: {
        kind: "link",
        href: DISCORD_LINK_START_PATH,
        label: "Connect Discord",
        external: false,
      },
      secondary: null,
      explainer:
        "Connect your Discord account and we will open a private channel for you in the Ripple server. That is where we answer you.",
    };
  }

  if (state.guildId !== null && state.supportChannelId !== null) {
    return {
      primary: {
        kind: "channel",
        href: discordChannelUrl(state.guildId, state.supportChannelId),
        label: "Open your support channel",
        external: true,
      },
      secondary: null,
      explainer:
        "This is your own private channel. Only you and the Ripple team can read it.",
    };
  }

  if (invite === null) {
    // Connected, but the sweep has not made the channel (or the automatic join
    // failed). Re-running the link flow re-joins them; no public invite.
    return {
      primary: {
        kind: "link",
        href: DISCORD_LINK_START_PATH,
        label: "Reconnect Discord",
        external: false,
      },
      secondary: null,
      explainer:
        "Your Discord account is connected. Your private channel appears in the Ripple server within a few minutes. If it does not, reconnect and we will add you to the server again.",
    };
  }

  return {
    primary: {
      kind: "server",
      href: invite,
      label: "Open Discord",
      external: true,
    },
    secondary: null,
    explainer:
      "Your Discord account is connected. If you are not in the Ripple server yet, this link takes you in, and your private channel appears there shortly after you join.",
  };
}
