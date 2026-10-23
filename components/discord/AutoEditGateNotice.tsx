"use client";

/**
 * components/discord/AutoEditGateNotice.tsx — the BLOCKED-STATE panel for
 * auto-editing, ready to drop into the composer.
 *
 * Renders NOTHING when the gate is open, so a member never sees a box telling
 * them about a rule they already satisfy. When it is closed it shows the
 * server's own sentence and exactly one appropriate way forward:
 *
 *   reason=not_linked   → "Connect Discord"  → /api/oauth/discord/link
 *   reason=not_in_guild → "Join the Discord" → the invite the server supplied
 *   userActionable=false→ "Try again"        → re-ask; NO join/connect offer
 *
 * ═══ THE not_linked HREF IS NOT joinUrl ════════════════════════════════════
 * The server sends `joinUrl` (the invite) on EVERY outcome, including
 * `not_linked`, where its `actionLabel` is "Connect Discord". Wiring the label
 * to the url naively would send a creator who needs to LINK to the invite page
 * for a server they are probably already in — where nothing they do changes
 * the answer. So the destination for `not_linked` is the link route, and the
 * label is still the server's.
 *
 * ═══ WHAT THIS DELIBERATELY DOES NOT DO ════════════════════════════════════
 * It does not touch the auto-edit toggle, the composer's schedule step, or the
 * publish path. Those files belong to another lane. This is a leaf: render the
 * state, offer the fix, and let the owning surface decide what to disable.
 */
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { useAutoEditGate, type AutoEditGatePayload } from "./useAutoEditGate";
import { cn } from "@/lib/utils";

export interface AutoEditGateNoticeProps {
  /** Skip the fetch entirely (e.g. the surface is collapsed). */
  enabled?: boolean;
  className?: string;
}

/** Where the CTA goes. See the docblock — `not_linked` is the special case. */
export function gateActionHref(gate: AutoEditGatePayload): string {
  return gate.reason === "not_linked" ? DISCORD_LINK_START_PATH : gate.joinUrl;
}

/**
 * Presentational half — takes an already-resolved gate. Exported so a surface
 * that already holds the payload (or a review harness) can render every state
 * without a network round trip.
 */
export function AutoEditGateNoticeBody({
  gate,
  onRetry,
  className,
}: {
  gate: AutoEditGatePayload;
  onRetry?: () => void;
  className?: string;
}) {
  if (gate.allowed) return null;

  const href = gateActionHref(gate);
  const retryAfter = gate.retryAfterSeconds;

  return (
    <div
      data-testid="auto-edit-gate-notice"
      data-reason={gate.reason}
      className={cn(
        "flex items-start gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5",
        "shadow-[inset_2px_0_0_var(--color-warning)]",
        className,
      )}
    >
      <DiscordIcon className="mt-0.5 h-4 w-4 shrink-0 text-themed-dim" />
      <div className="min-w-0 flex-1 space-y-2">
        {/* The server's sentence, verbatim. */}
        <p className="text-body-sm text-themed-muted">{gate.message}</p>

        {typeof retryAfter === "number" && retryAfter > 0 && (
          <p className="text-control text-themed-dim tabular-nums">
            You can check again in about {retryAfter}s.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {gate.userActionable ? (
            <a
              href={href}
              // The invite is off-site; the link route is our own redirect and
              // must stay in this tab so the callback lands back on /settings.
              {...(gate.reason === "not_linked"
                ? {}
                : { target: "_blank", rel: "noopener noreferrer" })}
              className="inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
            >
              {/* currentColor, not Discord blurple: this lane is under a
                  semantic-tokens-only rule, and the mark reads as Discord from
                  its shape alone at 14px. */}
              <DiscordIcon className="h-3.5 w-3.5" />
              {gate.actionLabel}
            </a>
          ) : (
            onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-8 items-center px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed border border-[var(--border-strong)]"
              >
                Try again
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}

/** The one-tag version: fetches, renders nothing until it knows. */
export function AutoEditGateNotice({ enabled, className }: AutoEditGateNoticeProps) {
  const { status, gate, refresh } = useAutoEditGate({ enabled });

  if (status === "error") {
    // The ONLY hand-written blocked-state sentence in this pair, and the only
    // one that can never drift from the server's copy — because there was no
    // server answer. It claims nothing about Discord or about the creator.
    return (
      <div
        data-testid="auto-edit-gate-notice"
        data-reason="unavailable"
        className={cn(
          "flex items-start gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5",
          "shadow-[inset_2px_0_0_var(--color-warning)]",
          className,
        )}
      >
        <DiscordIcon className="mt-0.5 h-4 w-4 shrink-0 text-themed-dim" />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-body-sm text-themed-muted">
            We couldn&apos;t check your Discord connection just now.
          </p>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex h-8 items-center px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed border border-[var(--border-strong)]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (status !== "ready" || gate === null) return null;

  return <AutoEditGateNoticeBody gate={gate} onRetry={refresh} className={className} />;
}
