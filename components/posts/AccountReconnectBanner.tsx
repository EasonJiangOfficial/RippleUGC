"use client";

import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import {
  postNeedsAccountReconnect,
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

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-themed">
            Reconnect {label} to publish
          </p>
          <p className="mt-1 text-xs text-themed-muted">
            {label}&apos;s login session expired or was invalidated by Meta. Reconnect the
            account, then retry the failed target — your other platforms are unaffected.
          </p>
          <Link
            href="/tools?tab=accounts"
            className="mt-2 inline-flex text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
          >
            Go to Accounts →
          </Link>
        </div>
      </div>
    </div>
  );
}
