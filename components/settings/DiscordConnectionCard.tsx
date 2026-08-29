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
 * anywhere else would leave the nine statuses landing on a page with nothing to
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
import { DISCORD_INVITE_URL } from "@/components/layout/JoinDiscordCard";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { Translator } from "@/lib/i18n/catalogue";

/**
 * Same invite JoinDiscordCard uses. That sidebar card is permanently
 * dismissible, so a user who hid it still needs a route to the server from
 * this settings card. Connecting does not create private channels; joining
 * the guild does (lib/discord/provisioning.ts).
 */
function JoinRippleServerLink({ label }: { label: string }) {
  return (
    <a
      href={DISCORD_INVITE_URL}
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
}: {
  sentenceKey: "discord.description" | "discord.notConnected";
  t: Translator<"workspace">;
}) {
  const [before, after = ""] = t(sentenceKey).split("{joinLink}");
  return (
    <>
      {before}
      <JoinRippleServerLink label={t("discord.joinLink")} />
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
 * router — so a test (and a screenshot pass) can render all nine callback
 * statuses and every panel directly, and so no state of this card is reachable
 * only through a network sequence.
 */
export interface DiscordConnectionCardViewProps {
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
        description={<WithJoinLink sentenceKey="discord.description" t={t} />}
      />

      <div className="space-y-4">
        {notice && (
          <DiscordLinkCallbackNotice notice={notice} onRetry={onConnect} />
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
          <div
            data-testid="discord-not-connected"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            <p className="text-sm text-themed-muted">
              <WithJoinLink sentenceKey="discord.notConnected" t={t} />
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
function DiscordConnectionCardInner({ returnTo }: { returnTo: string }) {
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
}: { returnTo?: string } = {}) {
  return (
    <Suspense fallback={null}>
      <DiscordConnectionCardInner returnTo={returnTo} />
    </Suspense>
  );
}
