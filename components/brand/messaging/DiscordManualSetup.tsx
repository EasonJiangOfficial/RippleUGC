"use client";

/**
 * DiscordManualSetup — manual Discord server setup for Auto Feedback.
 *
 * The alternative to the OAuth bot-install flow: the brand invites the Ripple
 * bot themselves (invite link from GET /api/brand/messaging/discord/manual),
 * then pastes their server ID (+ optional default channel ID). Saving POSTs the
 * same route, which verifies the bot can actually see the guild/channel BEFORE
 * persisting — a typo'd or bot-less server never reaches the DB.
 *
 * Collapsed by default behind a quiet toggle: "Set up manually" when not
 * connected, "Change server" when connected (with the current server shown).
 * On success the parent reloads its connection state, flipping the card to
 * Connected so the ChannelMappingTable loads. A 422 (bot missing / bad channel)
 * renders inline, including the invite link when Discord says the bot isn't in
 * the guild. Greys out when the server has no Discord env (`configured: false`).
 *
 * Design system: themed tokens, glass-input fields, secondary Buttons — matches
 * the surrounding MessagingIntegrationCard idiom.
 */

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type {
  DiscordManualDisconnectResponse,
  DiscordManualErrorResponse,
  DiscordManualSaveResponse,
  DiscordManualSetupInfo,
} from "@/lib/approval/messaging-types";

interface DiscordManualSetupProps {
  readonly connected: boolean;
  /** Reload the parent card's connection state after a successful save. */
  readonly onConnected: () => void;
}

const MANUAL_PATH = "/api/brand/messaging/discord/manual";

/** Mirror of the server-side snowflake check, for instant inline feedback. */
const SNOWFLAKE_RE = /^\d{17,20}$/;

/** Strip whitespace and surrounding quotes/backticks from a pasted id. */
function stripIdDecorations(raw: string): string {
  return raw.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
}

interface InlineError {
  readonly message: string;
  readonly inviteUrl: string | null;
}

export function DiscordManualSetup({
  connected,
  onConnected,
}: DiscordManualSetupProps) {
  const [info, setInfo] = useState<DiscordManualSetupInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [guildIdInput, setGuildIdInput] = useState("");
  const [channelIdInput, setChannelIdInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [inlineError, setInlineError] = useState<InlineError | null>(null);
  // Disconnect: a two-step inline confirm (NEVER window.confirm — it blocks the
  // event loop and freezes the app). First click arms `confirmingDisconnect`;
  // the second click actually deletes.
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(MANUAL_PATH, { cache: "no-store" });
        if (!res.ok) return; // quiet — the toggle still renders, save re-checks
        const data = (await res.json()) as DiscordManualSetupInfo;
        if (!cancelled) setInfo(data);
      } catch {
        // Quiet — a failed info load just means no invite link / server line.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = useCallback(async () => {
    const guildId = stripIdDecorations(guildIdInput);
    const channelId = stripIdDecorations(channelIdInput);

    // Client-side mirror of the server validation for instant feedback — the
    // route re-validates at the boundary regardless.
    if (!SNOWFLAKE_RE.test(guildId)) {
      setInlineError({
        message: "Server ID should be a 17 to 20 digit number. Copy it via Copy Server ID.",
        inviteUrl: null,
      });
      return;
    }
    if (channelId !== "" && !SNOWFLAKE_RE.test(channelId)) {
      setInlineError({
        message: "Default channel ID should be a 17 to 20 digit number, or leave it blank.",
        inviteUrl: null,
      });
      return;
    }

    setSaving(true);
    setInlineError(null);
    try {
      const res = await fetch(MANUAL_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          guildId,
          ...(channelId !== "" ? { defaultChannelId: channelId } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | DiscordManualSaveResponse
        | DiscordManualErrorResponse
        | null;

      if (!res.ok || !data || !("ok" in data)) {
        const err = data as DiscordManualErrorResponse | null;
        setInlineError({
          message: err?.error ?? "Couldn't save your server. Please try again.",
          inviteUrl: err?.inviteUrl ?? null,
        });
        return;
      }

      // Success: reflect the new connection locally (immutable update), close
      // the form, and let the parent reload — the card flips to Connected.
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              connection: {
                guildId: data.guildId,
                guildName: data.guildName,
                channelId: data.channelId,
              },
            }
          : prev,
      );
      setGuildIdInput("");
      setChannelIdInput("");
      setOpen(false);
      onConnected();
    } catch {
      setInlineError({
        message: "Couldn't save your server. Please check your connection and try again.",
        inviteUrl: null,
      });
    } finally {
      setSaving(false);
    }
  }, [guildIdInput, channelIdInput, onConnected]);

  const handleDisconnect = useCallback(async () => {
    setDisconnecting(true);
    setDisconnectError(null);
    try {
      const res = await fetch(MANUAL_PATH, { method: "DELETE" });
      const data = (await res.json().catch(() => null)) as
        | DiscordManualDisconnectResponse
        | DiscordManualErrorResponse
        | null;

      if (!res.ok || !data || !("ok" in data)) {
        const err = data as DiscordManualErrorResponse | null;
        setDisconnectError(
          err?.error ?? "Couldn't disconnect. Please try again.",
        );
        return;
      }

      // Success: clear the local connection (immutable update), close the form,
      // reset the confirm/change state, and let the parent reload — the card
      // flips back to the disconnected "Connect Discord" CTA.
      setInfo((prev) => (prev ? { ...prev, connection: null } : prev));
      setConfirmingDisconnect(false);
      setOpen(false);
      setInlineError(null);
      onConnected();
    } catch {
      setDisconnectError(
        "Couldn't disconnect. Please check your connection and try again.",
      );
    } finally {
      setDisconnecting(false);
    }
  }, [onConnected]);

  const configured = info?.configured ?? false;
  const Chevron = open ? ChevronUp : ChevronDown;

  return (
    <div className="mt-4">
      {connected && info?.connection && (
        <p
          data-testid="discord-connected-server"
          className="mb-1.5 text-body-sm text-themed-dim"
        >
          Server:{" "}
          <span className="text-themed font-medium">
            {info.connection.guildName ?? info.connection.guildId}
          </span>{" "}
          <span className="font-mono">({info.connection.guildId})</span>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <button
          type="button"
          data-testid="discord-manual-toggle"
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-1 text-body-sm text-themed-dim transition-colors duration-state ease-state hover:text-themed"
        >
          <Chevron className="h-3.5 w-3.5" />
          {connected ? "Change server" : "Set up manually"}
        </button>

        {connected &&
          (confirmingDisconnect ? (
            <span className="inline-flex items-center gap-2 text-body-sm">
              <span data-testid="discord-disconnect-confirm-label" className="text-themed-dim">
                Disconnect Discord?
              </span>
              <button
                type="button"
                data-testid="discord-disconnect-confirm"
                onClick={() => void handleDisconnect()}
                disabled={disconnecting}
                className="font-medium text-[var(--color-danger)] hover:underline disabled:opacity-50"
              >
                {disconnecting ? "Disconnecting…" : "Yes, disconnect"}
              </button>
              <button
                type="button"
                data-testid="discord-disconnect-cancel"
                onClick={() => {
                  setConfirmingDisconnect(false);
                  setDisconnectError(null);
                }}
                disabled={disconnecting}
                className="text-themed-dim hover:text-themed disabled:opacity-50"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              data-testid="discord-disconnect"
              onClick={() => {
                setConfirmingDisconnect(true);
                setDisconnectError(null);
              }}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-danger)] hover:underline transition-colors"
            >
              Disconnect
            </button>
          ))}
      </div>

      {disconnectError && (
        <p
          data-testid="discord-disconnect-error"
          className="mt-1.5 text-xs text-[var(--color-danger)]"
        >
          {disconnectError}
        </p>
      )}

      {open && (
        <div
          data-testid="discord-manual-form"
          className="mt-3 space-y-4 border border-[var(--hairline)] p-4"
        >
          {!configured && (
            <p data-testid="discord-manual-unconfigured" className="text-body-sm text-themed-dim">
              Manual setup isn&apos;t available yet. Discord isn&apos;t configured on
              this server. Contact support.
            </p>
          )}

          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              1. Invite the Ripple bot to your server
            </p>
            {info?.inviteUrl ? (
              <a
                href={info.inviteUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="discord-manual-invite"
              >
                <Button variant="secondary" size="sm" type="button" disabled={!configured}>
                  <ExternalLink className="h-4 w-4 mr-1.5" />
                  Invite the Ripple bot
                </Button>
              </a>
            ) : (
              <p className="text-body-sm text-themed-dim">
                The invite link will appear once Discord is configured.
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="discord-manual-guild-id"
              className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
            >
              2. Server ID
            </label>
            <input
              id="discord-manual-guild-id"
              data-testid="discord-manual-guild-id"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 123456789012345678"
              value={guildIdInput}
              onChange={(e) => setGuildIdInput(e.target.value)}
              disabled={!configured || saving}
              className="glass-input w-full max-w-sm px-3 py-2 text-body-sm disabled:opacity-50"
            />
            <p className="mt-1 text-body-sm text-themed-dim">
              Discord → Settings → Advanced → enable Developer Mode, then
              right-click your server → Copy Server ID.
            </p>
          </div>

          <div>
            <label
              htmlFor="discord-manual-channel-id"
              className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
            >
              Default channel ID <span className="text-themed-dim">(optional)</span>
            </label>
            <input
              id="discord-manual-channel-id"
              data-testid="discord-manual-channel-id"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 987654321098765432"
              value={channelIdInput}
              onChange={(e) => setChannelIdInput(e.target.value)}
              disabled={!configured || saving}
              className="glass-input w-full max-w-sm px-3 py-2 text-body-sm disabled:opacity-50"
            />
            <p className="mt-1 text-body-sm text-themed-dim">
              Fallback channel for creators without a channel mapping.
            </p>
          </div>

          {inlineError && (
            <p
              data-testid="discord-manual-error"
              className="text-xs text-[var(--color-danger)]"
            >
              {inlineError.message}{" "}
              {inlineError.inviteUrl && (
                <a
                  href={inlineError.inviteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="discord-manual-error-invite"
                  className="underline font-medium"
                >
                  Invite the bot
                </a>
              )}
            </p>
          )}

          <Button
            variant="secondary"
            size="sm"
            type="button"
            data-testid="discord-manual-save"
            onClick={() => void handleSave()}
            disabled={!configured || saving || stripIdDecorations(guildIdInput) === ""}
            isLoading={saving}
          >
            {connected ? "Save server change" : "Save server"}
          </Button>
        </div>
      )}
    </div>
  );
}
