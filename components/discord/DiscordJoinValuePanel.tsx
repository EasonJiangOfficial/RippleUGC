"use client";

/**
 * components/discord/DiscordJoinValuePanel.tsx — THE JOIN STEP'S ARGUMENT.
 *
 * Owner, verbatim (2026-08-14): *"make the creator join the discord in their
 * onboarding too, and they should have their own flow that creates a private
 * channel for them"*.
 *
 * ═══ WHY THIS EXISTS AND A BUTTON DOES NOT ═════════════════════════════════
 * The join step is OPTIONAL (see `CreatorOnboardingStep.optional`). An optional
 * step has to earn the click, so this panel states the two concrete things a
 * creator gets — a private support channel and a private editing channel, both
 * visible to nobody but them and the Ripple team — before it offers anything to
 * press. A bare "Connect Discord" button asks a paying customer to sign up for
 * a third-party product on trust.
 *
 * ═══ IT NEVER CLAIMS MORE THAN IT KNOWS ════════════════════════════════════
 * The status line reports the MEMBERSHIP and the CHANNELS as two separate
 * facts, because they are. A creator can be a confirmed member for ten minutes
 * before the reconciler opens their channels, and on a deployment with no
 * DISCORD_COMMUNITY_STAFF_ROLE_IDS they will never open at all. "You're in" on
 * either of those would be the silent-success failure this whole feature is
 * meant to avoid, so each is its own state with its own sentence, straight from
 * the server (`lib/discord/creator-join-gate.ts`).
 *
 * ═══ THE ROW CARRIES A BUTTON IN EVERY STATE (owner, 2026-09-05) ═══════════
 * Verbatim: not linked → *"Connect Discord"*; linked but not in the server →
 * *"Join the Ripple Discord"*; joined with channels open → *"Reconnect
 * Discord"* beside *"Open your Discord channel"*.
 *
 * ⛳ THAT LAST STATE IS WHY THE ACTIONS ARE OWNED HERE RATHER THAN DELEGATED TO
 * `AutoEditGateNoticeBody`, WHICH THIS PANEL USED TO RENDER. That component
 * returns NULL for an allowed gate — correct for an auto-edit gate, which has
 * nothing to say once it opens, and wrong for a roadmap row, which must still
 * offer the way back in when a creator's link has gone stale. Owner, same day:
 * *"dont mark it as done on the max account I need to reconnect to the
 * discord."* A joined creator with no button is exactly the dead end that
 * report describes. The gate's own `actionLabel` is not used for the same
 * reason: it says "Join the Discord", and the owner named these words.
 *
 * The refusal SENTENCE is still the server's, verbatim (`gate.message`), and
 * the "we could not check" retry is still a retry, not a join.
 *
 * ═══ DESIGN (docs/design/ripple-v2-visual-spec.md) ═════════════════════════
 * Radius 0. Depth is structural: a 1px hairline frame plus a 2px inset edge in
 * the status colour, never a shadow and never a filled pill. Status is
 * typographic — a 7px square dot plus a micro mono caps label — so the state is
 * legible without colour vision, and the label carries the meaning on its own.
 * Semantic tokens only, so both themes are correct by construction.
 */
import { DiscordIcon } from "@/components/ui/PlatformIcon";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import type { CreatorDiscordJoinGateView } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * The resolved status line: a colour token, a mono caps word, and a sentence.
 *
 * ⚠️ THE WORD IS NOT DECORATION. Every state is distinguishable from the label
 * alone, so "never colour alone" holds. The dot repeats the state in colour for
 * people who read it faster that way; it is never the only carrier.
 */
export interface JoinStatusLine {
  readonly label: string;
  readonly tone: "success" | "primary" | "warning" | "danger" | "neutral";
  readonly detail: string | null;
}

const TONE_COLOR: Record<JoinStatusLine["tone"], string> = {
  success: "var(--color-success)",
  primary: "var(--color-primary)",
  warning: "var(--color-warning)",
  danger: "var(--color-danger)",
  neutral: "var(--glass-text-dim)",
};

/**
 * PURE, and exported for exactly that reason: this is the piece where a wrong
 * branch tells a creator their channels are open when they are not, so it is
 * asserted directly in unit tests rather than through a DOM.
 *
 * Membership is checked FIRST. The channel state is only meaningful for a
 * confirmed member, and the server already collapses it to "unknown" otherwise.
 */
export function resolveJoinStatus(gate: CreatorDiscordJoinGateView): JoinStatusLine {
  if (!gate.allowed) {
    if (gate.reason === "not_configured") {
      return { label: "Not enabled", tone: "neutral", detail: gate.message };
    }
    // `userActionable` is the branch, NOT `reason`: when we could not check at
    // all (our bot, a 429, Discord down) the creator must never be told they
    // have not joined. Same rule useAutoEditGate documents.
    return gate.userActionable
      ? { label: "Not joined", tone: "warning", detail: gate.message }
      : { label: "Cannot check", tone: "neutral", detail: gate.message };
  }

  switch (gate.channels) {
    case "ready":
      return { label: "Channels open", tone: "success", detail: gate.channelMessage };
    case "pending":
      return { label: "Opening channels", tone: "primary", detail: gate.channelMessage };
    case "stalled":
      // Distinct from BOTH "pending" and "unavailable" on purpose. The app's
      // own config is complete, so "not enabled" would be wrong; but the sweep
      // that creates the channels runs on a different service and is not
      // running, so "about ten minutes" would be a promise nobody is keeping.
      return { label: "Not running", tone: "warning", detail: gate.channelMessage };
    case "failed":
      return { label: "Could not open", tone: "danger", detail: gate.channelMessage };
    case "unavailable":
      return { label: "Channels not enabled", tone: "warning", detail: gate.channelMessage };
    default:
      // Joined, and we have nothing truthful to say about the channels. Report
      // the membership only. Claiming a channel here would be inventing one.
      return { label: "Joined", tone: "success", detail: gate.message };
  }
}

/**
 * ⛔ THE TWO CHANNEL ROWS ARE GONE (owner, 2026-08-31: *"it looks too fucking
 * chunky. Get rid of the part talking about the editor channel and support
 * channel. Just mention connecting to Discord. The creator will see the
 * channels themselves once they join"*).
 *
 * They described the support and editing channels at length, above the button
 * that was the only thing to do on the card. Two paragraphs of promise to earn
 * one click is the wrong trade, and the channels explain themselves the moment
 * a creator is inside the server.
 *
 * What survives is the part that cannot be seen from outside: the STATE (are
 * you in, did the channels open) and the way forward.
 */

/** One action on the panel's footer row. Off-site links open in a new tab. */
interface JoinAction {
  readonly key: string;
  readonly href: string;
  readonly label: string;
  readonly external: boolean;
}

/**
 * WHAT THE CREATOR CAN PRESS, IN EVERY STATE — pure, and exported so the
 * branch is asserted directly rather than through a DOM.
 *
 * ⚠️ THE LINK ROUTE IS IN-TAB AND THE INVITE IS NOT, and that is not a style
 * choice: `/api/oauth/discord/link` is our own redirect and its callback has to
 * land back in this tab, while `discord.gg/...` is somebody else's site.
 *
 * `channelUrl` is null on every deployment where the provisioning sweep has not
 * opened the creator's room yet, and a null one renders NO button rather than a
 * `discord.com/channels/null/null` — the dead link `resolveSupportDestination`
 * already refuses to build.
 */
export function resolveJoinActions(
  gate: CreatorDiscordJoinGateView,
  channelUrl?: string | null,
): JoinAction[] {
  if (!gate.allowed) {
    // "We could not check" is not a state anyone can act their way out of; the
    // panel offers `Try again` instead, below.
    if (!gate.userActionable) return [];
    return gate.reason === "not_linked"
      ? [
          {
            key: "connect",
            href: DISCORD_LINK_START_PATH,
            label: "Connect Discord",
            external: false,
          },
        ]
      : [
          {
            key: "join",
            href: gate.joinUrl,
            label: "Join the Ripple Discord",
            external: true,
          },
        ];
  }
  // JOINED. The relink comes first because it is the one that fixes something:
  // owner, 2026-09-05, *"I need to reconnect to the discord"*.
  const actions: JoinAction[] = [
    {
      key: "reconnect",
      href: DISCORD_LINK_START_PATH,
      label: "Reconnect Discord",
      external: false,
    },
  ];
  if (typeof channelUrl === "string" && channelUrl.length > 0) {
    actions.push({
      key: "channel",
      href: channelUrl,
      label: "Open your Discord channel",
      external: true,
    });
  }
  return actions;
}

export function DiscordJoinValuePanel({
  gate,
  channelUrl,
  onRetry,
}: {
  /** The server's answer. Null while unknown: render nothing, claim nothing. */
  gate: CreatorDiscordJoinGateView | null;
  /** Deep link into this creator's own private support channel, or null. */
  channelUrl?: string | null;
  onRetry?: () => void;
}) {
  if (gate === null) return null;
  const status = resolveJoinStatus(gate);
  const color = TONE_COLOR[status.tone];
  const actions = resolveJoinActions(gate, channelUrl);

  return (
    <section
      id="discord-join-value-panel"
      data-testid="discord-join-value-panel"
      data-status={status.label}
      data-channels={gate.channels}
      data-reason={gate.reason}
      className="border border-[var(--hairline)] bg-[var(--surface-secondary)]"
      style={{ boxShadow: `inset 2px 0 0 ${color}` }}
    >
      {/* ── Header: the feature, and its state, on one line ── */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--hairline)] p-3.5">
        <span className="inline-flex items-center gap-2 font-mono text-micro uppercase text-themed-muted">
          <DiscordIcon className="h-3.5 w-3.5" />
          Ripple Discord
        </span>
        <span
          className="inline-flex items-center gap-1.5 font-mono text-micro uppercase"
          style={{ color }}
        >
          <span
            aria-hidden="true"
            className="h-[7px] w-[7px] shrink-0 bg-current"
          />
          {status.label}
        </span>
      </header>


      {/* ── The honest sentence for wherever they actually are.
             ONLY on the joined path. When the gate is closed the sentence IS
             `gate.message`, and `AutoEditGateNoticeBody` below already renders
             it verbatim alongside the one right way forward — printing it here
             too would say the same thing twice in two different boxes. ── */}
      {gate.allowed && status.detail !== null && (
        <p
          data-testid="discord-join-status-detail"
          className="border-t border-[var(--hairline)] p-3.5 text-body-sm text-themed-muted"
        >
          {status.detail}
        </p>
      )}

      {/* ── The refusal sentence, verbatim from the server. Only when the gate
             is closed: the joined path already printed its own detail above. ── */}
      {!gate.allowed && (
        <p
          data-testid="discord-join-status-detail"
          className="border-t border-[var(--hairline)] p-3.5 text-body-sm text-themed-muted"
        >
          {gate.message}
        </p>
      )}

      {/* ── THE WAY FORWARD, IN EVERY STATE. See `resolveJoinActions`: the
             joined row keeps "Reconnect Discord" because a creator whose link
             has gone stale has nowhere else to fix it. ── */}
      {(actions.length > 0 || (!gate.allowed && !gate.userActionable && onRetry)) && (
        <div
          data-testid="discord-join-actions"
          className="flex flex-wrap items-center gap-2 border-t border-[var(--hairline)] p-3.5"
        >
          {actions.map((action) => (
            <a
              key={action.key}
              href={action.href}
              data-testid={`discord-join-action-${action.key}`}
              {...(action.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              className="inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
            >
              {/* currentColor, not Discord blurple: this lane is under a
                  semantic-tokens-only rule, and the mark reads as Discord from
                  its shape alone at 14px. */}
              <DiscordIcon className="h-3.5 w-3.5" />
              {action.label}
            </a>
          ))}
          {!gate.allowed && !gate.userActionable && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex h-8 items-center border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
            >
              Try again
            </button>
          )}
        </div>
      )}
    </section>
  );
}
