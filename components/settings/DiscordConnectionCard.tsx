"use client";

/**
 * components/settings/DiscordConnectionCard.tsx — THE ENTRY POINT THE DISCORD
 * FEATURE DID NOT HAVE.
 *
 * ═══ THE PROBLEM ═══════════════════════════════════════════════════════════
 * The whole membership + provisioning backend shipped with NO UI. Nothing in
 * the tree linked to `/api/oauth/discord/link`, so no creator could ever link
 * a Discord account, so `assertAutoEditingAllowed` returned `not_linked` for
 * every user forever and auto-editing was unreachable for 100% of creators.
 *
 * (The three other "Connect Discord" strings in the tree — DiscordManualSetup,
 * MessagingSettingsCard, AlertsDigestCreatorList — are the BRAND BOT-INSTALL
 * flow, `scope=bot`, which never identifies a human. Different feature, and
 * this card must never be wired to it.)
 *
 * ═══ WHY /settings, AND WHY PAGE-LEVEL ═════════════════════════════════════
 * The destination was already decided by the backend: the OAuth callback ends
 * EVERY path with `redirect(/settings?discord=<status>)`. Putting the card
 * anywhere else would leave the nine statuses landing on a page that has
 * nothing to say about them.
 *
 * It is mounted ONCE, by `app/settings/page.tsx` itself, above the facet
 * groups — not inside the creator group — for three reasons:
 *   1. The callback redirects EVERY authenticated session here, including a
 *      brand/community owner who has no creator facet. Mounting it inside a
 *      gated group would make some statuses invisible to the person who just
 *      triggered them.
 *   2. Exactly one mount site means it can never render twice on a dual
 *      account (the duplicate-heading class of bug).
 *   3. As a post-redirect landing it has to be readable without scrolling past
 *      the profile, password and appearance cards.
 *
 * ═══ WHAT IT SHOWS ═════════════════════════════════════════════════════════
 * - The result of a just-finished flow, one distinct message per status, from
 *   `lib/discord/link-status.ts`. The param is then STRIPPED from the URL so a
 *   refresh does not re-announce a stale outcome.
 * - Connected / not connected, with the date, so a creator never re-links
 *   because the button still said "Connect".
 * - When connected, the auto-editing gate's OWN sentence — so a linked creator
 *   who is not in the guild is told that here, in the server's words, instead
 *   of discovering it in the composer.
 * - A disconnect path, behind a two-step confirmation, because
 *   `User.discordUserId` is @unique: linking the wrong account used to lock
 *   the right one out permanently.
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
import { AutoEditGateNoticeBody } from "@/components/discord/AutoEditGateNotice";
import {
  useAutoEditGate,
  type AutoEditGatePayload,
} from "@/components/discord/useAutoEditGate";

/** Mirrors `DiscordLinkStatusPayload` from app/api/discord/link/route.ts. */
export interface LinkStatus {
  linked: boolean;
  linkedAt: string | null;
  discordUserId: string | null;
  configured: boolean;
  missingConfig: string[];
  startPath: string;
}

/** Tone → the semantic status token for the notice's inset accent edge. */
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
      className={`border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5 ${TONE_EDGE[notice.tone]}`}
    >
      <p className="text-body-sm font-medium text-themed">{notice.title}</p>
      <p className="mt-1 text-body-sm text-themed-muted">{notice.message}</p>
      {notice.retryLabel !== null && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2.5 inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
        >
          <DiscordIcon className="h-3.5 w-3.5" />
          {notice.retryLabel}
        </button>
      )}
    </div>
  );
}

/**
 * PURE PRESENTATIONAL HALF. Every state as props, no fetching, no router — so
 * the review harness (`/review/harness/discord-connection`) can render all
 * nine callback statuses and every panel side by side for a screenshot pass,
 * and so no state of this card is only reachable through a network sequence.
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
  /** The auto-editing gate answer, when one has arrived for a LINKED account. */
  gate: AutoEditGatePayload | null;
  onConnect: () => void;
  onReload: () => void;
  onStartDisconnect: () => void;
  onCancelDisconnect: () => void;
  onConfirmDisconnect: () => void;
  onGateRetry: () => void;
}

export function DiscordConnectionCardView({
  notice,
  status,
  isLoading,
  loadFailed,
  confirmingDisconnect,
  isDisconnecting,
  gate,
  onConnect,
  onReload,
  onStartDisconnect,
  onCancelDisconnect,
  onConfirmDisconnect,
  onGateRetry,
}: DiscordConnectionCardViewProps) {
  const linked = status?.linked === true;
  const linkedAtLabel = (() => {
    if (!status?.linkedAt) return null;
    const d = new Date(status.linkedAt);
    return Number.isNaN(d.getTime()) ? null : format(d, "MMMM d, yyyy");
  })();

  return (
    <Card className="p-5" data-testid="discord-connection-card">
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <DiscordIcon className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-themed">Discord</h2>
          {/* Re-keyed 2026-08-14. It used to say only "Auto-editing needs it",
              which framed the whole feature as a prerequisite for something
              most creators have not tried yet. The reason a creator joins is
              the two private channels they get; auto-editing is a consequence,
              not the pitch. */}
          <p className="text-xs text-themed-dim">
            Connect your Discord account and join the Ripple server. You get your own
            private channels, and auto-editing unlocks.
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {notice && <DiscordLinkCallbackNotice notice={notice} onRetry={onConnect} />}

        {isLoading ? (
          <div className="flex items-center gap-2 text-body-sm text-themed-dim">
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading"
              size={16}
            />
            Checking your Discord connection…
          </div>
        ) : loadFailed ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-body-sm text-themed-muted">
              We couldn&apos;t read your Discord connection just now.
            </p>
            <button
              type="button"
              onClick={onReload}
              className="inline-flex h-8 items-center border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
            >
              Try again
            </button>
          </div>
        ) : linked ? (
          <>
            <div
              data-testid="discord-linked-state"
              className="flex flex-wrap items-center justify-between gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--color-success)]"
            >
              <div className="min-w-0">
                <p className="text-body-sm font-medium text-themed">
                  Discord account connected
                </p>
                <p className="mt-0.5 text-control text-themed-dim">
                  {linkedAtLabel
                    ? `Connected on ${linkedAtLabel}`
                    : "Connected"}
                  {status?.discordUserId ? (
                    <>
                      {" · "}
                      <span className="font-mono text-mono-data">
                        ID {status.discordUserId}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              {!confirmingDisconnect && (
                <button
                  type="button"
                  onClick={onStartDisconnect}
                  className="inline-flex h-8 shrink-0 items-center border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
                >
                  Disconnect
                </button>
              )}
            </div>

            {confirmingDisconnect && (
              <div
                data-testid="discord-disconnect-confirm"
                className="border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] p-3.5"
              >
                <p className="text-body-sm text-themed">
                  Disconnect this Discord account?
                </p>
                <p className="mt-1 text-body-sm text-themed-muted">
                  Auto-editing will stop being available until you connect an account
                  again. This frees the Discord account to be linked elsewhere.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={onConfirmDisconnect}
                    disabled={isDisconnecting}
                    className="inline-flex h-8 items-center border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] px-2.5 text-control text-[var(--color-danger)] transition-colors duration-state ease-state hover:bg-[color-mix(in_srgb,var(--color-danger)_25%,transparent)] disabled:opacity-50"
                  >
                    {isDisconnecting ? "Disconnecting…" : "Yes, disconnect"}
                  </button>
                  <button
                    type="button"
                    onClick={onCancelDisconnect}
                    disabled={isDisconnecting}
                    className="inline-flex h-8 items-center px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* The server's own membership sentence, so a linked-but-not-joined
                creator learns it HERE rather than in the composer. Renders
                nothing when the gate is open. */}
            {gate !== null && (
              <AutoEditGateNoticeBody gate={gate} onRetry={onGateRetry} />
            )}
          </>
        ) : status?.configured === false ? (
          <div
            data-testid="discord-not-configured"
            className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--color-danger)]"
          >
            <p className="text-body-sm font-medium text-themed">
              Discord connecting isn&apos;t switched on yet
            </p>
            <p className="mt-1 text-body-sm text-themed-muted">
              This deployment has no Discord app credentials, so there is nothing to
              connect to yet. Nothing you did. Auto-editing stays unavailable until
              it&apos;s configured.
            </p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-body-sm text-themed-muted">
              Not connected. We only read your Discord username: we never post as you,
              and we don&apos;t keep a Discord token.
            </p>
            <button
              type="button"
              data-testid="discord-connect-button"
              onClick={onConnect}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 border border-[var(--border-strong)] px-3.5 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
            >
              <DiscordIcon className="h-4 w-4" />
              Connect Discord
            </button>
          </div>
        )}
      </div>
    </Card>
  );
}


function DiscordConnectionCardInner() {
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
  // the creator has already dealt with.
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
    router.replace(qs ? `/settings?${qs}` : "/settings", { scroll: false });
  }, [router, searchParams]);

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

  const linked = status?.linked === true;
  const { status: gateStatus, gate, refresh: refreshGate } = useAutoEditGate({
    enabled: linked,
  });

  const startLink = () => {
    // A full navigation, not a fetch: the route answers with a 302 to
    // discord.com, which fetch() would follow into an opaque CORS failure.
    window.location.href = status?.startPath ?? DISCORD_LINK_START_PATH;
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
        toast.error(data?.error ?? "Couldn't disconnect Discord. Please try again.");
        return;
      }
      const data = await safeJson<LinkStatus>(res);
      if (data !== null) setStatus(data);
      setConfirmingDisconnect(false);
      setNotice(null);
      toast.success("Discord disconnected");
    } catch {
      toast.error("Couldn't disconnect Discord. Please try again.");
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
      gate={gateStatus === "ready" ? gate : null}
      onConnect={startLink}
      onReload={() => void load()}
      onStartDisconnect={() => setConfirmingDisconnect(true)}
      onCancelDisconnect={() => setConfirmingDisconnect(false)}
      onConfirmDisconnect={() => void handleDisconnect()}
      onGateRetry={refreshGate}
    />
  );
}

/**
 * `useSearchParams()` forces a client bailout at build time unless it sits
 * under a Suspense boundary — the same wrapper `app/posts/create/page.tsx`
 * uses. Keeping it INSIDE this module means the settings page mounts one tag
 * and cannot forget the boundary.
 */
export function DiscordConnectionCard() {
  return (
    <Suspense fallback={null}>
      <DiscordConnectionCardInner />
    </Suspense>
  );
}
