"use client";

/**
 * components/settings/DiscordConnectionCard.tsx — THE ENTRY POINT THE DISCORD
 * LINK DID NOT HAVE.
 *
 * ═══ THE PROBLEM ═══════════════════════════════════════════════════════════
 * The per-user identity link (`User.discordUserId`, migration
 * 20260809140000_discord_user_link) shipped with its OAuth pair and NO UI.
 * Nothing in the app linked to `/api/oauth/discord/link`, so the ONLY way in
 * was the ephemeral reply a slash command sends to an unlinked Discord account
 * (lib/discord/commands/handle.ts). A person who had never run a slash command
 * could not discover the feature, and a person who linked the WRONG Discord
 * account could not undo it, because `User.discordUserId` is @unique.
 *
 * (The other "Connect Discord" strings in the tree — DiscordManualSetup,
 * AlertsDiscordCard — are the BRAND BOT-INSTALL flow, `scope=bot`, which never
 * identifies a human. Different feature, and this card must never be wired to
 * it.)
 *
 * ═══ WHY /settings, AND WHY PAGE-LEVEL ═════════════════════════════════════
 * The destination was already decided by the backend: the OAuth callback ends
 * EVERY path with `redirect(/settings?discord=<status>)`. Putting the card
 * anywhere else would leave those statuses landing on a page with nothing to
 * say about them.
 *
 * It is mounted ONCE by `app/settings/page.tsx` itself, above the facet tabs,
 * for three reasons:
 *   1. The callback redirects EVERY authenticated session here, including a
 *      brand/community owner who has no creator facet. Mounting it inside a
 *      gated facet group would make some statuses invisible to the very person
 *      who just triggered them.
 *   2. Exactly one mount site means it can never render twice on a dual
 *      account (the duplicate-heading class of bug).
 *   3. As a post-redirect landing it has to be readable without first picking
 *      the right tab.
 *
 * ═══ WHAT IT SHOWS ═════════════════════════════════════════════════════════
 * - The result of a just-finished flow, one distinct message per status, from
 *   `lib/discord/link-status.ts`. The param is then STRIPPED from the URL so a
 *   refresh does not re-announce a stale outcome.
 * - Connected / not connected, with the Discord DISPLAY NAME (never the raw
 *   snowflake) and the date, so nobody re-links because the button still said
 *   "Connect".
 * - WHICH HALF IS MISSING. Being paid needs a connected account AND a place in
 *   the Ripple server; the payout gate refuses on either. The card used to know
 *   only "connected", so somebody who connected and never joined was told
 *   nothing at all and stayed quietly unpayable. `serverHalfPanel` below splits
 *   that into the three answers the membership check actually gives.
 * - A disconnect path behind a two-step confirmation that states the real
 *   consequence, and only the real one: the Discord bot stops knowing who you
 *   are, so `/remind` and `/note` stop working for you. It does NOT stop the
 *   daily digest or alert pings, which post to a server channel and are not
 *   keyed on any individual link, and saying otherwise would be a scare.
 */
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  DISCORD_LINK_START_PATH,
  describeDiscordLinkStatus,
  parseDiscordLinkStatus,
  type DiscordLinkNotice,
  type DiscordLinkNoticeTone,
} from "@/lib/discord/link-status";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "@/lib/discord/community-config";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { Translator } from "@/lib/i18n/catalogue";

/**
 * The community invite, kept ONLY as this card's recovery route to the server
 * (the automatic `guilds.join` can fail, and the invite grants the role at
 * once). It used to live in JoinDiscordCard; the sidebar card now starts the
 * Connect flow instead and holds no invite. Connecting does not create private
 * channels; joining the guild does (lib/discord/provisioning.ts).
 */
export const DISCORD_INVITE_URL = DEFAULT_DISCORD_COMMUNITY_INVITE_URL;

function JoinRippleServerLink({
  label,
  /**
   * ⚠️ WHICH INVITE THIS IS DECIDES WHICH ROLE THE PERSON LANDS WITH.
   * `discord.gg/G7EqMRW5FU` grants UGC Creator; the editor invite grants
   * Editor. Both are correct for their own audience and neither is a default
   * that suits both, so the CALLER passes it — an editor settings page must
   * not hand an editor the creator invite (it did until 2026-08-29).
   *
   * Defaulted to the community invite so every existing creator-side caller
   * stays byte-identical.
   */
  inviteUrl = DISCORD_INVITE_URL,
}: { label: string; inviteUrl?: string }) {
  return (
    <a
      href={inviteUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="discord-join-server-link"
      className="font-medium text-[#5865F2] underline-offset-2 hover:underline"
    >
      {label}
    </a>
  );
}

/**
 * A sentence whose `{joinLink}` token has to be a styled `<a>`, not text. The
 * string is asked for WITHOUT vars and split on the token, so a translator
 * still chooses where the link goes inside their own sentence. Exactly the
 * shape `workspace.application.email.notice` already uses.
 */
function WithJoinLink({
  sentenceKey,
  t,
  inviteUrl,
  communityInviteAllowed,
  plain = false,
}: {
  sentenceKey: "discord.description" | "discord.notConnected";
  t: Translator<"workspace">;
  inviteUrl?: string;
  /**
   * TRUE only when the community invite may be an anchor: the user is linked AND
   * the server has said `entitled: true`. Loading, a failed load, unlinked and
   * not entitled all render the words as plain text.
   */
  communityInviteAllowed: boolean;
  /** Not entitled: the label as plain text for ANY invite, so the sentence stays whole but carries no invite. */
  plain?: boolean;
}) {
  const [before, after = ""] = t(sentenceKey).split("{joinLink}");
  // 2026-10-12 owner: members must "connect their discord by October 15th or
  // they will be removed". Joining through the public COMMUNITY invite never
  // links a Ripple account, so an unlinked creator gets the words as plain
  // text and joins through the Connect button instead. The editor invite (a
  // different URL, passed by the editor pages) stays a link.
  const isCommunityInvite = (inviteUrl ?? DISCORD_INVITE_URL) === DISCORD_INVITE_URL;
  return (
    <>
      {before}
      {plain || (isCommunityInvite && !communityInviteAllowed) ? (
        <span data-testid="discord-join-server-text">{t("discord.joinLink")}</span>
      ) : (
        <JoinRippleServerLink label={t("discord.joinLink")} inviteUrl={inviteUrl} />
      )}
      {after}
    </>
  );
}

/** Mirrors `DiscordLinkStatusPayload` from app/api/discord/link/route.ts. */
export interface LinkStatus {
  linked: boolean;
  linkedAt: string | null;
  discordUsername: string | null;
  configured: boolean;
  missingConfig: string[];
  startPath: string;
  /**
   * ─── THE SERVER HALF ───────────────────────────────────────────────────────
   * Being paid needs BOTH a connected account and a place in the Ripple server,
   * and the payout gate refuses on either. These three come straight from the
   * one membership check; the card only chooses a sentence.
   *
   * OPTIONAL because a payload without them is not a lie, it is silence: the
   * card then renders exactly what it rendered before this existed, rather than
   * asserting a membership nobody told it about.
   */
  inGuild?: boolean;
  /** `member` | `not_in_guild` | `not_configured` | … — verbatim, never re-derived. */
  membershipReason?: string;
  /** FALSE = WE could not check. Must never be phrased as the person's fault. */
  membershipUserActionable?: boolean;
  /**
   * TRUE = the sweep has granted the role and opened the channels.
   * FALSE = in the guild, still waiting on a tick.
   * NULL/absent = we cannot tell, and the card then claims nothing about it.
   * Straight from `DiscordMemberProvision.provisionedAt`; never re-derived.
   */
  provisioned?: boolean | null;
  /** FALSE = free tier or expired trial: the sweep kicks them, so no invite anywhere. Absent = entitled. */
  entitled?: boolean;
}

/**
 * WHICH HALF IS MISSING, as one panel. Three outcomes, three different actions:
 *
 *   in the server        → confirm it, and say nothing is blocking them.
 *   NOT in the server    → the invite, and the plain reason payouts are shut.
 *   we could not check   → say it is ours, and still offer the invite, because
 *                          a manual join works whether or not our check does.
 *
 * Returns null when the caller sent no membership fields at all: silence beats
 * a guess on the panel whose whole job is to stop the guessing.
 */
function serverHalfPanel(
  status: LinkStatus | null,
  t: Translator<"workspace">,
): {
  testId: string;
  edge: string;
  title: string;
  body: string;
  offerInvite: boolean;
} | null {
  if (status?.linked !== true || status.membershipReason === undefined) return null;
  if (status.inGuild === true) {
    /**
     * ⚠️ IN THE GUILD IS NOT SET UP, AND SAYING SO WAS A REAL BUG.
     * The OAuth callback's `guilds.join` adds the member with NO role and NO
     * channels; the Railway sweep grants both on its next tick. The owner
     * connected a second account here, read "both halves are done", and then
     * reported *"I dont see the new channel for me created"* — the card had
     * claimed a set-up that had not happened yet.
     *
     * `provisioned === false` is the ONLY branch that changes: null (we cannot
     * tell) keeps the old sentence rather than inventing a wait.
     */
    if (status.provisioned === false) {
      return {
        testId: "discord-guild-setting-up",
        edge: "shadow-[inset_2px_0_0_var(--color-warning)]",
        title: t("discord.server.setup.title"),
        body: t("discord.server.setup.body"),
        // They are already IN the guild, so an invite is not a route to
        // anything. Offering one here would be busywork dressed as a fix.
        offerInvite: false,
      };
    }
    return {
      testId: "discord-guild-member",
      edge: "shadow-[inset_2px_0_0_var(--color-success)]",
      title: t("discord.server.member.title"),
      body: t("discord.server.member.body"),
      offerInvite: false,
    };
  }
  if (status.membershipUserActionable === true) {
    return {
      testId: "discord-guild-missing",
      edge: "shadow-[inset_2px_0_0_var(--color-warning)]",
      title: t("discord.server.missing.title"),
      body: t("discord.server.missing.body"),
      offerInvite: true,
    };
  }
  // NOT the person's fault, and the copy says so before it says anything else.
  return {
    testId: "discord-guild-unknown",
    edge: "shadow-[inset_2px_0_0_var(--border-strong)]",
    title: t("discord.server.unknown.title"),
    body: t("discord.server.unknown.body"),
    offerInvite: true,
  };
}

/**
 * Tone → the semantic status token for the notice's inset accent edge.
 * `bg-[var(--x)]/NN` compiles to zero CSS on Tailwind 3.4, so every translucent
 * fill in this file is a literal color-mix().
 */
const TONE_EDGE: Record<DiscordLinkNoticeTone, string> = {
  success: "shadow-[inset_2px_0_0_var(--color-success)]",
  info: "shadow-[inset_2px_0_0_var(--link)]",
  warning: "shadow-[inset_2px_0_0_var(--color-warning)]",
  danger: "shadow-[inset_2px_0_0_var(--color-danger)]",
};

export function DiscordLinkCallbackNotice({
  notice,
  onRetry,
}: {
  notice: DiscordLinkNotice;
  onRetry: () => void;
}) {
  return (
    <div
      data-testid="discord-link-notice"
      data-status={notice.status}
      data-tone={notice.tone}
      role="status"
      className={`rounded-lg border border-themed bg-[var(--surface-secondary)] p-3.5 ${TONE_EDGE[notice.tone]}`}
    >
      <p className="text-sm font-medium text-themed">{notice.title}</p>
      <p className="mt-1 text-sm text-themed-muted">{notice.message}</p>
      {notice.retryLabel !== null && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2.5 inline-flex min-h-9 items-center gap-1.5 rounded-md border border-themed px-2.5 text-sm text-themed transition-colors hover:bg-[var(--surface-hover)]"
        >
          <DiscordIcon className="h-3.5 w-3.5" />
          {notice.retryLabel}
        </button>
      )}
    </div>
  );
}

/**
 * PURE PRESENTATIONAL HALF. Every state arrives as a prop — no fetching, no
 * router — so a test (and a screenshot pass) can render every callback
 * statuses and every panel directly, and so no state of this card is reachable
 * only through a network sequence.
 */
export interface DiscordConnectionCardViewProps {
  /**
   * The invite to offer. Omitted = the community invite (correct for every
   * creator surface); `/editor/settings` passes the editor invite so an editor
   * lands with the Editor role instead of UGC Creator.
   */
  inviteUrl?: string;
  /** The `?discord=` outcome, already parsed. */
  notice: DiscordLinkNotice | null;
  /** The link status from GET /api/discord/link, or null while unknown. */
  status: LinkStatus | null;
  isLoading: boolean;
  loadFailed: boolean;
  confirmingDisconnect: boolean;
  isDisconnecting: boolean;
  onConnect: () => void;
  onReload: () => void;
  onStartDisconnect: () => void;
  onCancelDisconnect: () => void;
  onConfirmDisconnect: () => void;
}

export function DiscordConnectionCardView({
  inviteUrl,
  notice,
  status,
  isLoading,
  loadFailed,
  confirmingDisconnect,
  isDisconnecting,
  onConnect,
  onReload,
  onStartDisconnect,
  onCancelDisconnect,
  onConfirmDisconnect,
}: DiscordConnectionCardViewProps) {
  /**
   * ⚠️ ALSO MOUNTED BY THE CREATOR /settings PAGE, which is OUTSIDE
   * `EditorLocaleProvider`. `useEditorT` returns the English translator there,
   * so that surface renders byte-identical copy and only /editor/settings
   * changes language.
   */
  const t = useEditorT("workspace");
  const linked = status?.linked === true;
  // The community invite is an anchor only once the server has CONFIRMED
  // entitlement: never while loading, after a failed load, or for a free user.
  const communityInviteAllowed = linked && status?.entitled === true;
  const isCommunityInvite = (inviteUrl ?? DISCORD_INVITE_URL) === DISCORD_INVITE_URL;
  /**
   * NOT ENTITLED = the notice already says they cannot join until they upgrade.
   * The server half ("you have not joined yet, joining takes one click") and the
   * description's invite link would offer the exact thing the notice withholds,
   * and the sweep would kick them within minutes. Show the upgrade copy alone.
   */
  // SERVER-DRIVEN too: the `?discord=` param is stripped after one render, so a
  // kicked free user reloading /settings must still get no invite (they would
  // rejoin, be kicked next tick, and loop).
  const notEntitled = notice?.status === "not_entitled" || status?.entitled === false;
  const upgradeNotice = linked && status?.entitled === false && notice?.status !== "not_entitled"
    ? describeDiscordLinkStatus("not_entitled")
    : null;
  const serverHalf = notEntitled ? null : serverHalfPanel(status, t);
  const linkedAtLabel = (() => {
    if (!status?.linkedAt) return null;
    const d = new Date(status.linkedAt);
    return Number.isNaN(d.getTime()) ? null : format(d, "MMMM d, yyyy");
  })();

  return (
    <Card className="p-4" data-testid="discord-connection-card">
      {/* The tile used to be a --color-primary wash. Blue means ACTION, and a
          card's own subject glyph is not one — the same rule that keeps a
          coloured icon from looking pressable. Neutral well, like every other
          settings card. */}
      <SettingsCardHeader
        icon={DiscordIcon}
        title="Discord"
        description={
          // Not entitled: no description at all. Its only invite sits mid-sentence,
          // and the not_entitled notice already explains.
          notEntitled ? undefined : (
            <WithJoinLink sentenceKey="discord.description" t={t} inviteUrl={inviteUrl} communityInviteAllowed={communityInviteAllowed} />
          )
        }
      />

      <div className="space-y-4">
        {notice && (
          <DiscordLinkCallbackNotice notice={notice} onRetry={onConnect} />
        )}
        {upgradeNotice && (
          <DiscordLinkCallbackNotice notice={upgradeNotice} onRetry={onConnect} />
        )}

        {isLoading ? (
          <div
            data-testid="discord-loading"
            className="flex items-center gap-2 text-sm text-themed-dim"
          >
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading"
              size={16}
            />
            {t("discord.checking")}
          </div>
        ) : loadFailed ? (
          <div
            data-testid="discord-load-failed"
            className="flex flex-wrap items-center gap-3"
          >
            <p className="text-sm text-themed-muted">
              {t("discord.loadFailed")}
            </p>
            <button
              type="button"
              onClick={onReload}
              className="inline-flex min-h-9 items-center rounded-md border border-themed px-2.5 text-sm text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
            >
              {t("discord.retry")}
            </button>
          </div>
        ) : linked ? (
          <>
            <div
              data-testid="discord-linked-state"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-themed bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--color-success)]"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-themed">
                  {status?.discordUsername
                    ? t("discord.connectedAs", {
                        name: status.discordUsername,
                      })
                    : t("discord.connectedGeneric")}
                </p>
                <p className="mt-0.5 text-xs text-themed-dim">
                  {linkedAtLabel
                    ? t("discord.connectedOn", { date: linkedAtLabel })
                    : t("discord.connectedShort")}
                </p>
              </div>
              {!confirmingDisconnect && (
                <button
                  type="button"
                  data-testid="discord-disconnect-button"
                  onClick={onStartDisconnect}
                  className="inline-flex min-h-9 shrink-0 items-center rounded-md border border-themed px-2.5 text-sm text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
                >
                  {t("discord.disconnect")}
                </button>
              )}
            </div>

            {serverHalf && (
              <div
                data-testid={serverHalf.testId}
                data-reason={status?.membershipReason}
                className={`rounded-lg border border-themed bg-[var(--surface-secondary)] p-3.5 ${serverHalf.edge}`}
              >
                <p className="text-sm font-medium text-themed">{serverHalf.title}</p>
                <p className="mt-1 text-sm text-themed-muted">{serverHalf.body}</p>
                {serverHalf.offerInvite && (!isCommunityInvite || communityInviteAllowed) && (
                  <p className="mt-2 text-sm text-themed-muted">
                    <JoinRippleServerLink label={t("discord.joinLink")} inviteUrl={inviteUrl} />
                  </p>
                )}
              </div>
            )}

            {confirmingDisconnect && (
              <div
                data-testid="discord-disconnect-confirm"
                className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3.5"
              >
                <p className="text-sm font-medium text-themed">
                  {t("discord.disconnect.title")}
                </p>
                {/* The HONEST consequence, and only the honest one. The Discord
                    bot resolves a slash command to a Ripple account through
                    User.discordUserId (lib/discord/commands/roster.ts), so
                    clearing it is exactly what stops. The daily digest and
                    alert pings post to a server channel and are NOT keyed on
                    this link, so they keep arriving, and the copy says so
                    rather than letting the user guess the worst. */}
                <p className="mt-1 text-sm text-themed-muted">
                  {t("discord.disconnect.body1")}
                </p>
                <p className="mt-1 text-sm text-themed-muted">
                  {t("discord.disconnect.body2")}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="discord-disconnect-confirm-button"
                    onClick={onConfirmDisconnect}
                    disabled={isDisconnecting}
                    className="inline-flex min-h-9 items-center rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] px-2.5 text-sm text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_25%,transparent)] disabled:opacity-50"
                  >
                    {isDisconnecting
                      ? t("discord.disconnect.working")
                      : t("discord.disconnect.confirm")}
                  </button>
                  <button
                    type="button"
                    onClick={onCancelDisconnect}
                    disabled={isDisconnecting}
                    className="inline-flex min-h-9 items-center rounded-md px-2.5 text-sm text-themed-muted transition-colors hover:text-themed disabled:opacity-50"
                  >
                    {t("discord.disconnect.cancel")}
                  </button>
                </div>
              </div>
            )}
          </>
        ) : status?.configured === false ? (
          <div
            data-testid="discord-not-configured"
            /* Neutral left rule, not red. Nothing has failed here and the
               copy says so in as many words ("You did nothing wrong") — this
               is the site telling the creator a feature is not switched on
               yet. Red for reassurance is backwards, and every false red
               spends the credibility the real ones need. */
            className="rounded-lg border border-themed bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--border-strong)]"
          >
            <p className="text-sm font-medium text-themed">
              {t("discord.notConfigured.title")}
            </p>
            <p className="mt-1 text-sm text-themed-muted">
              {t("discord.notConfigured.body")}
            </p>
          </div>
        ) : (
          /**
           * ─── THE SURPRISE THIS LAYOUT EXISTS TO REMOVE ────────────────────
           * Owner, 2026-08-29: *"when I tried connecting discord it directed
           * to here, it didnt say it was inviting me to the server it was a
           * oauth connection thing"*.
           *
           * Every word he needed WAS on the card. It was in grey prose in a
           * column BESIDE the button, which is where a reader's eye does not
           * go on the way to pressing something. So this is a STACK, not a
           * row: the button, and then directly beneath it, in the same weight
           * as body text, the thing Discord's consent screen is about to ask.
           *
           * A stack also survives 390px, where the old `justify-between` row
           * wrapped the sentence and the button into an order nobody chose.
           */
          <div data-testid="discord-not-connected" className="space-y-2.5">
            <p className="text-sm text-themed-muted">
              <WithJoinLink sentenceKey="discord.notConnected" t={t} inviteUrl={inviteUrl} communityInviteAllowed={false} plain={notEntitled} />
              {/* ⚠️ ENGLISH LITERAL ON PURPOSE, and the one string on this card
                  that is. It is pinned verbatim by DiscordConnectionCard.test
                  ("one step and not two") as the claim the `guilds.join` scope
                  earns, so it is asserted rather than translated. Not entitled:
                  the callback links but does not add them, so it is withheld. */}
              {!notEntitled && " Connecting also puts you in the Ripple server, so this is one step and not two."}
            </p>
            <button
              type="button"
              data-testid="discord-connect-button"
              onClick={onConnect}
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-themed px-3.5 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
            >
              <DiscordIcon className="h-4 w-4" />
              {t("discord.connect")}
            </button>
            {/* NOT muted. This is the sentence that was ignored last time. */}
            <p
              data-testid="discord-consent-notice"
              className="text-sm text-themed"
            >
              {t("discord.consentNotice")}
            </p>
            {/* Being in the server and being SET UP are minutes apart, and the
                card says so before the wait rather than after the complaint. */}
            {!notEntitled && (
              <p data-testid="discord-setup-wait" className="text-sm text-themed-muted">
                {t("discord.setupWait")}
                {/* "Joining with the link above" only makes sense when the card
                    actually shows the community invite above it. */}
                {!isCommunityInvite || communityInviteAllowed ? ` ${t("discord.joinFaster")}` : null}
              </p>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/**
 * WHERE THIS CARD LIVES, so the link round-trip comes back to it.
 *
 * Owner, 2026-08-27: *"joining the discord should be in their settings too"*.
 * An EDITOR mounting this card at /editor/settings is CONFINED by middleware:
 * both the callback's editor default (/editor/onboarding) and this component's
 * own `/settings` param-strip would move them off the page they were on. One
 * prop fixes both — it is appended to the start route (which allowlists it and
 * signs it into the state) and used as the base for the param strip.
 */
function DiscordConnectionCardInner({
  returnTo,
  inviteUrl,
}: {
  returnTo: string;
  inviteUrl?: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();

  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  // The `?discord=` outcome is read ONCE and held in state; the param is then
  // removed from the URL. Without that, a refresh (or a back-navigation) would
  // re-announce a link that happened minutes ago, or keep shouting a failure
  // the user has already dealt with.
  const [notice, setNotice] = useState<DiscordLinkNotice | null>(null);
  const consumedParam = useRef(false);

  useEffect(() => {
    if (consumedParam.current) return;
    const parsed = parseDiscordLinkStatus(searchParams?.get("discord"));
    consumedParam.current = true;
    if (parsed === null) return;
    setNotice(describeDiscordLinkStatus(parsed));
    // Strip only OUR param — any other query the page carries survives.
    const next = new URLSearchParams(searchParams?.toString() ?? "");
    next.delete("discord");
    const qs = next.toString();
    router.replace(qs ? `${returnTo}?${qs}` : returnTo, { scroll: false });
  }, [router, searchParams, returnTo]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/discord/link", {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        setLoadFailed(true);
        return;
      }
      const data = await safeJson<LinkStatus>(res);
      if (data === null) {
        setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setStatus(data);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const startLink = () => {
    // A full navigation, not a fetch: the route answers with a 302 to
    // discord.com, which fetch() would follow into an opaque CORS failure.
    // The route mints the signed, session-bound state — the client never holds
    // or constructs it.
    const start = status?.startPath ?? DISCORD_LINK_START_PATH;
    window.location.href = `${start}?returnTo=${encodeURIComponent(returnTo)}`;
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    try {
      const res = await fetch("/api/discord/link", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DISCONNECT" }),
      });
      if (!res.ok) {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(
          data?.error ?? "Could not disconnect Discord. Please try again.",
        );
        return;
      }
      const data = await safeJson<LinkStatus>(res);
      if (data !== null) setStatus(data);
      setConfirmingDisconnect(false);
      setNotice(null);
      toast.success("Discord disconnected");
    } catch {
      toast.error("Could not disconnect Discord. Please try again.");
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <DiscordConnectionCardView
      inviteUrl={inviteUrl}
      notice={notice}
      status={status}
      isLoading={isLoading}
      loadFailed={loadFailed}
      confirmingDisconnect={confirmingDisconnect}
      isDisconnecting={isDisconnecting}
      onConnect={startLink}
      onReload={() => void load()}
      onStartDisconnect={() => setConfirmingDisconnect(true)}
      onCancelDisconnect={() => setConfirmingDisconnect(false)}
      onConfirmDisconnect={() => void handleDisconnect()}
    />
  );
}

/**
 * `useSearchParams()` forces a client bailout at build time unless it sits
 * under a Suspense boundary. Keeping the boundary INSIDE this module means the
 * settings page mounts one tag and cannot forget it.
 */
export function DiscordConnectionCard({
  /** Default keeps every existing caller (app/settings/page.tsx) byte-identical. */
  returnTo = "/settings",
  /**
   * The invite this card offers. Server-resolved and passed down, because
   * `DISCORD_EDITOR_INVITE_URL` is a server env var a client component cannot
   * read. Omitted = the community invite, which is right for every creator
   * surface. `/editor/settings` passes the editor one.
   */
  inviteUrl,
}: { returnTo?: string; inviteUrl?: string } = {}) {
  return (
    <Suspense fallback={null}>
      <DiscordConnectionCardInner returnTo={returnTo} inviteUrl={inviteUrl} />
    </Suspense>
  );
}
