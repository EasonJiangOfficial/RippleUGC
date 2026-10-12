"use client";

import { notFound } from "next/navigation";
import {
  DiscordConnectionCardView,
  type LinkStatus,
} from "@/components/settings/DiscordConnectionCard";
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import type { AutoEditGatePayload } from "@/components/discord/useAutoEditGate";
import {
  DISCORD_LINK_STATUSES,
  describeDiscordLinkStatus,
} from "@/lib/discord/link-status";

/**
 * Visual-verification harness — the Discord connection card and the
 * auto-editing gate panel, in EVERY state, with no network at all.
 *
 * Why this page exists: the states this lane cares about are otherwise only
 * reachable by completing a real Discord OAuth round trip (many different
 * redirect outcomes), or by having a bot token, a guild id and a rate limit —
 * i.e. none of them are screenshot-able. Every panel below is the REAL
 * component driven by props, so what you see here is what /settings renders.
 *
 * Judge, in BOTH themes and at 390px:
 *   - that the `?discord=` outcomes each read as a different thing, and in
 *     particular that "you pressed Cancel" and "our credentials are missing"
 *     do not look or read alike;
 *   - that a connected account never shows a "Connect" affordance;
 *   - that the blocked-gate panel never tells a member they have not joined.
 *
 * Gated out of production builds like every sibling harness page: this route
 * only renders under `next dev`.
 */

const NOOP = () => {};

const UNLINKED: LinkStatus = {
  linked: false,
  linkedAt: null,
  discordUsername: null,
  configured: true,
  missingConfig: [],
  startPath: "/api/oauth/discord/link",
};

const LINKED: LinkStatus = {
  ...UNLINKED,
  linked: true,
  linkedAt: "2026-08-05T10:00:00.000Z",
  discordUsername: "ripple_member",
};

/**
 * The THREE truths a connected account can be in. Only the first one means the
 * person can be paid, and before this panel existed all three looked identical.
 */
const LINKED_IN_GUILD: LinkStatus = {
  ...LINKED,
  inGuild: true,
  membershipReason: "member",
  membershipUserActionable: false,
};
/**
 * ⚠️ THE STATE THE OWNER LANDED IN AND THE CARD USED TO DENY. `guilds.join`
 * adds the member with no role and no channels; the Railway sweep grants both
 * on its next tick, up to ten minutes later. Anyone who has JUST connected is
 * in exactly this state, which is why the `?discord=linked` callback below
 * pairs with it rather than with the fully-provisioned one.
 */
const LINKED_SETTING_UP: LinkStatus = { ...LINKED_IN_GUILD, provisioned: false };
/** In the guild AND stamped by the sweep. The only genuinely finished state. */
const LINKED_PROVISIONED: LinkStatus = { ...LINKED_IN_GUILD, provisioned: true };
const LINKED_NOT_IN_GUILD: LinkStatus = {
  ...LINKED,
  inGuild: false,
  membershipReason: "not_in_guild",
  membershipUserActionable: true,
};
const LINKED_UNCHECKABLE: LinkStatus = {
  ...LINKED,
  inGuild: false,
  membershipReason: "bot_misconfigured",
  // OUR bot, not their fault. This panel must not read like the one above.
  membershipUserActionable: false,
};

const UNCONFIGURED: LinkStatus = {
  ...UNLINKED,
  configured: false,
  missingConfig: ["DISCORD_CLIENT_ID"],
};

/** The gate payloads, copied from lib/discord/auto-edit-gate.ts's own copy. */
const GATES: AutoEditGatePayload[] = [
  {
    allowed: false,
    reason: "not_in_guild",
    message:
      "Auto-editing is for members of the Ripple Discord. Join the server with the " +
      "account you connected and it'll unlock.",
    joinUrl: "https://discord.gg/example",
    actionLabel: "Join the Discord",
    userActionable: true,
  },
  {
    allowed: false,
    reason: "not_linked",
    message:
      "Auto-editing is for members of the Ripple Discord. Connect your Discord account " +
      "to turn it on — it takes a few seconds and we only read your username.",
    joinUrl: "https://discord.gg/example",
    actionLabel: "Connect Discord",
    userActionable: true,
  },
  {
    allowed: false,
    reason: "bot_misconfigured",
    message:
      "We couldn't verify your Discord membership — our Discord bot is misconfigured. " +
      "This is on us, not you; auto-editing stays off until it's fixed.",
    joinUrl: "https://discord.gg/example",
    actionLabel: "Join the Discord",
    userActionable: false,
  },
  {
    allowed: false,
    reason: "rate_limited",
    message:
      "Discord is rate limiting us right now, so we can't confirm your membership. " +
      "Try again in a moment — auto-editing stays off until we can check.",
    joinUrl: "https://discord.gg/example",
    actionLabel: "Join the Discord",
    userActionable: false,
    retryAfterSeconds: 8,
  },
];

function Case({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <p className="font-mono text-micro uppercase tracking-[0.08em] text-themed-muted">
        {label}
      </p>
      {children}
    </section>
  );
}

function view(over: Partial<Parameters<typeof DiscordConnectionCardView>[0]>) {
  return (
    <DiscordConnectionCardView
      notice={null}
      status={UNLINKED}
      isLoading={false}
      loadFailed={false}
      confirmingDisconnect={false}
      isDisconnecting={false}
      onConnect={NOOP}
      onReload={NOOP}
      onStartDisconnect={NOOP}
      onCancelDisconnect={NOOP}
      onConfirmDisconnect={NOOP}
      {...over}
    />
  );
}

export default function DiscordConnectionHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-8">
        <div>
          <h1 className="text-heading-3 text-themed">
            Harness: Discord connection card + auto-edit gate
          </h1>
          <p className="mt-1 text-body-sm text-themed-muted">
            The real components, driven by props. No fetch, no Discord, no session.
          </p>
        </div>

        <Case label="Card — not connected (creator invite)">{view({})}</Case>
        {/* The SAME card as an editor sees it: /editor/settings passes the
            editor invite, which grants the Editor role on join. Both audiences
            are on this page on purpose, because the copy is shared. */}
        <Case label="Card — not connected (EDITOR invite)">
          {view({ inviteUrl: "https://discord.gg/pTyZQC4uHK" })}
        </Case>
        <Case label="Card — checking">{view({ isLoading: true, status: null })}</Case>
        <Case label="Card — our status endpoint failed">
          {view({ loadFailed: true, status: null })}
        </Case>
        <Case label="Card — deployment has no Discord credentials">
          {view({ status: UNCONFIGURED })}
        </Case>
        <Case label="Card — connected (server half unknown to this payload)">
          {view({ status: LINKED })}
        </Case>
        <Case label="Card — connected AND in the Ripple server, set up">
          {view({ status: LINKED_PROVISIONED })}
        </Case>
        <Case label="Card — in the server, sweep has NOT set them up yet">
          {view({ status: LINKED_SETTING_UP })}
        </Case>
        <Case label="Card — connected but NOT in the Ripple server">
          {view({ status: LINKED_NOT_IN_GUILD })}
        </Case>
        <Case label="Card — connected, membership not checkable (our fault)">
          {view({ status: LINKED_UNCHECKABLE })}
        </Case>
        <Case label="Card — connected, confirming disconnect">
          {view({ status: LINKED, confirmingDisconnect: true })}
        </Case>
        <Case label="Card — connected, disconnect in flight">
          {view({ status: LINKED, confirmingDisconnect: true, isDisconnecting: true })}
        </Case>
        {/* The auto-edit gate is no longer a prop on the card — it renders as
            its own panel, so every gate reason is covered by the GATES map
            below rather than as a card variant. */}

        {DISCORD_LINK_STATUSES.map((s) => (
          <Case key={s} label={`Callback — /settings?discord=${s}`}>
            {view({
              notice: describeDiscordLinkStatus(s),
              // A join outcome is a CONNECTED account: pairing those notices
              // with a "Not connected" body would misread as a failed link.
              // `not_entitled` is connected too: the link is stored, only the
              // guild join was withheld.
              status:
                s === "linked"
                  ? LINKED_SETTING_UP
                  : s.startsWith("linked_join") || s === "not_entitled"
                    ? LINKED_NOT_IN_GUILD
                    : UNLINKED,
            })}
          </Case>
        ))}

        {GATES.map((g) => (
          <Case key={g.reason} label={`Gate panel — reason=${g.reason}`}>
            <AutoEditGateNoticeBody gate={g} onRetry={NOOP} />
          </Case>
        ))}
      </div>
    </div>
  );
}
