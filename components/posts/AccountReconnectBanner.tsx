"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import {
  postNeedsAccountReconnect,
  postHasNeverGrantedPagePermissionFailure,
  reconnectPlatformsFromLogs,
  type PostLogLike,
} from "@/lib/posts/session-invalidated";

export function AccountReconnectBanner({ logs }: { logs: readonly PostLogLike[] }) {
  if (!postNeedsAccountReconnect(logs)) return null;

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
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-themed">
            Reconnect {label} to publish
          </p>
          <p className="mt-1 text-xs text-themed-muted">
            {isMissingPagePermission ? (
              <>
                Facebook needs Page permissions that weren&apos;t granted. Reconnect the
                account and approve ALL requested permissions — make sure your Facebook
                Page is selected.
              </>
            ) : (
              <>
                {label}&apos;s login session expired or was invalidated by Meta. Reconnect the
                account, then retry the failed target — your other platforms are unaffected.
              </>
            )}
          </p>
          <Link
            href="/accounts"
            className="mt-2 inline-flex text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
          >
            Go to Accounts →
          </Link>
        </div>
      </div>
    </div>
  );
}
