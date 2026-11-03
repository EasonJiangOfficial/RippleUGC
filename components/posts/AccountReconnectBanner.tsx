"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { formatHandle, platformDisplayName } from "@/lib/platform-display";
import { InlineReconnectButton, toReconnectPlatform } from "@/components/accounts/InlineReconnectButton";
import {
  postNeedsAccountReconnect,
  postHasNeverGrantedPagePermissionFailure,
  postNeedsMetaIdentityConfirmation,
  reconnectPlatformsFromLogs,
  type PostLogLike,
} from "@/lib/posts/session-invalidated";

/**
 * One account-action notice. Shared shell so every class of blocked publish
 * looks identical and only the words + the call-to-action differ.
 *
 * V2.1 (Signal · Grid · Klein): depth is STRUCTURAL, so this is a raised plate
 * with a load-bearing `--color-warning` frame and a 2px inset warning edge —
 * not a tinted amber wash. `--color-warning` measures 5.68:1 (Day) / 11.33:1
 * (Night) against the ground, well clear of the 3:1 non-text floor the frame
 * and the glyph need. Copy stays in the neutral text tokens so the warning
 * colour is spent on the STRUCTURE, once.
 */
const NOTICE_ACTION_CLASS =
  "mt-2 inline-flex text-body-sm font-medium text-[var(--color-primary)] transition-opacity duration-state ease-state hover:opacity-80";

function Notice({
  title,
  body,
  action,
  testId,
}: {
  title: React.ReactNode;
  body: React.ReactNode;
  action: React.ReactNode;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-4 py-3">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-themed">{title}</p>
          <p className="mt-1 text-body-sm text-themed-muted">{body}</p>
          {action}
        </div>
      </div>
    </div>
  );
}

/**
 * Post-detail notice for a publish blocked by an account-level problem.
 *
 * TWO independent classes, because the corrective action differs and naming
 * the wrong one costs the creator days:
 *  - RECONNECT (session invalidated / permission revoked / Page permissions
 *    never granted) — re-running OAuth genuinely fixes it.
 *  - META IDENTITY CHECKPOINT — reconnecting does NOT fix it; a human has to
 *    confirm their identity inside Meta. This shape was lumped into the
 *    reconnect class until 2026-07-26, which sent creators round a loop that
 *    could never clear the block.
 * A multi-target post can hit both at once, so both can render.
 */
export function AccountReconnectBanner({
  logs,
  reconnectPlatform,
  campaignId,
}: {
  logs: readonly PostLogLike[];
  /**
   * Platform of the account to reconnect, when the CALLER can name exactly one
   * (the post's single failing target). Given it, the notice grows an inline
   * Reconnect button instead of only pointing at the accounts page — the
   * creator fixes it without leaving the post. Omitted / ambiguous → the link,
   * exactly as before.
   *
   * The logs alone cannot supply this: `reconnectPlatformsFromLogs` only finds
   * a platform in the "Recovered stuck X" recovery shape, so most real
   * failures yield nothing. The caller has the targets and does know.
   */
  reconnectPlatform?: string | null;
  /** Campaign the post (and so the account) belongs to. */
  campaignId?: string | null;
}) {
  const needsIdentityConfirmation = postNeedsMetaIdentityConfirmation(logs);
  const needsReconnect = postNeedsAccountReconnect(logs);
  if (!needsIdentityConfirmation && !needsReconnect) return null;

  const platforms = reconnectPlatformsFromLogs(logs);
  const label =
    platforms.length === 1
      ? platforms[0].charAt(0).toUpperCase() + platforms[0].slice(1)
      : "your social";

  // A different Meta failure class from a plain expired/invalidated session:
  // the token is valid but the creator never granted the Page permissions
  // PFM needs. The generic "session expired" copy below names the wrong
  // cause and omits the fix (approving ALL Page permissions on reconnect),
  // so this class gets its own copy.
  const isMissingPagePermission = postHasNeverGrantedPagePermissionFailure(logs);

  return (
    <div className="space-y-3">
      {needsIdentityConfirmation && (
        <Notice
          title="Confirm your identity with Meta to publish"
          body={
            <>
              Meta paused publishing to this Facebook Page until the person who manages
              it confirms their identity. Your connection is fine. Reconnecting the
              account will NOT clear this. Open Meta Account Quality, complete the
              identity confirmation Meta is asking for, then retry the failed target.
            </>
          }
          action={
            <a
              href="https://business.facebook.com/accountquality"
              target="_blank"
              rel="noopener noreferrer"
              className={NOTICE_ACTION_CLASS}
            >
              Open Meta Account Quality →
            </a>
          }
        />
      )}

      {needsReconnect && (
        <Notice
          title={<>Reconnect {label} to publish</>}
          body={
            isMissingPagePermission ? (
              <>
                Facebook had trouble confirming Page permissions for this post. This is
                usually temporary and often clears on its own. Try Retry first; if it
                keeps failing, reconnect the account and approve ALL requested
                permissions. Make sure your Facebook Page is selected.
              </>
            ) : (
              <>
                {label}&apos;s login session expired or was invalidated by Meta. Reconnect the
                account, then retry the failed target; your other platforms are unaffected.
              </>
            )
          }
          action={
            toReconnectPlatform(reconnectPlatform) ? (
              <div className="mt-2">
                <InlineReconnectButton
                  platform={reconnectPlatform}
                  campaignId={campaignId}
                />
              </div>
            ) : (
              <Link
                href={ACCOUNTS_SURFACE_PATH}
                className={NOTICE_ACTION_CLASS}
              >
                Go to Accounts →
              </Link>
            )
          }
        />
      )}
    </div>
  );
}

/** "@a and @b", "@a, @b and @c", or "@a, @b, @c and 2 more": the student sees which. */
function nameHandles(handles: readonly string[]): string {
  const NAMED = 3;
  if (handles.length > NAMED) {
    return `${handles.slice(0, NAMED).join(", ")} and ${handles.length - NAMED} more`;
  }
  return `${handles.slice(0, -1).join(", ")} and ${handles[handles.length - 1]}`;
}

/**
 * Owner, 2026-11-03: *"if they want to post tell them to connect their
 * accounts again to post"*.
 *
 * A tracking-only account (added by username) is hidden from every posting
 * picker, so without this the picker is shorter, or empty, with no reason
 * given. Same shell as the reconnect notice above: it is the same class of
 * fact, "this account cannot publish until you log in to it".
 *
 * `onConnect` opens the Accounts surface in place (the composer's modal) so
 * the post being written survives. Without it the link navigates.
 */
export function TrackingOnlyNotice({
  accounts,
  onConnect,
}: {
  accounts: ReadonlyArray<{ readonly id: string; readonly username: string | null; readonly platform?: string | null }>;
  onConnect?: () => void;
}) {
  if (accounts.length === 0) return null;
  const one = accounts.length === 1;
  // "@maya on TikTok": one handle is often the same on two platforms.
  const label = (a: (typeof accounts)[number]) =>
    a.platform ? `${formatHandle(a.username)} on ${platformDisplayName(a.platform)}` : formatHandle(a.username);
  return (
    <Notice
      testId="tracking-only-notice"
      title={
        one
          ? `${label(accounts[0])} is tracking only.`
          : `${nameHandles(accounts.map(label))} are tracking only.`
      }
      body={one ? "Connect it again to post from Ripple." : "Connect them again to post from Ripple."}
      action={
        <Link
          href={ACCOUNTS_SURFACE_PATH}
          onClick={
            onConnect
              ? (e) => {
                  e.preventDefault();
                  onConnect();
                }
              : undefined
          }
          className={NOTICE_ACTION_CLASS}
        >
          Connect accounts →
        </Link>
      }
    />
  );
}
