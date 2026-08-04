"use client";

/**
 * Dual-account opt-in card (brand Settings) — lets the org OWNER (session role
 * BRAND) turn their brand login into ALSO a creator account: film, post, and
 * join campaigns under the same identity, without a second sign-up.
 *
 * Renders ONLY for the org account itself (role BRAND). Team members (editors /
 * VAs / managers) manage their own opt-in from their own surfaces — a delegated
 * seat must never flip the org owner's flag, and vice-versa; the endpoint keys
 * every write to the SESSION user, so this card can only ever toggle the
 * viewer's own row.
 *
 * The session claim (`isCreatorEnabled`) is the single source of truth for the
 * checkbox — there is NO optimistic local mirror. On toggle it persists via
 * {@link toggleCreatorAccount} (POST/DELETE /api/user/enable-creator), then
 * refreshes the session so the middleware creator-route wall lifts (or re-locks)
 * on the next navigation instead of after the ~5-min role re-check. That refresh
 * is retried once; if it still fails the DB flag is nonetheless persisted, so we
 * report an accurate "may take a few minutes to activate" success rather than a
 * misleading failure (round-2 NIT). Only a failed WRITE surfaces an error toast.
 */
import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { Card } from "@/components/shadcn/card";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { Clapperboard, ArrowRight } from "lucide-react";
import { CREATOR_WORKSPACE_HOME } from "@/lib/team/workspace";
import { toggleCreatorAccount } from "@/lib/creator/toggle-account";

export function CreatorAccountCard() {
  const { data: session, update } = useSession();
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  const user = session?.user as
    | { role?: string; isCreatorEnabled?: boolean }
    | undefined;
  const isOrgAccount = user?.role === "BRAND";
  // Source of truth is the session claim; a successful toggle refreshes it via
  // update(), so no separate local mirror is needed.
  const enabled = user?.isCreatorEnabled === true;

  if (!isOrgAccount) return null;

  const handleToggle = async (next: boolean) => {
    setSaving(true);
    const result = await toggleCreatorAccount(next, update);
    setSaving(false);

    if (!result.ok) {
      // Only a failed WRITE is a real failure — nothing was persisted.
      toast.error(result.error);
      return;
    }

    // A qualifying enable places the account on the PERMANENT MAX plan (owner
    // directive) — say so, but only when the server actually placed it
    // (result.maxGranted). Otherwise keep the prior "dashboard ready" copy.
    const placedOnMax = next && result.maxGranted === true;

    if (result.sessionRefreshed) {
      toast.success(
        next
          ? placedOnMax
            ? "Creator account enabled — you're on the MAX plan."
            : "Creator account enabled — your creator dashboard is ready."
          : "Creator account disabled. Your creator data is untouched.",
      );
    } else {
      // The write landed but the session refresh failed twice: the flag IS set;
      // it just surfaces on the next periodic re-check. Accurate copy, not a
      // misleading generic failure (round-2 NIT).
      toast.success(
        next
          ? placedOnMax
            ? "Creator account enabled — you're on the MAX plan. Access may take a few minutes to activate."
            : "Creator account enabled — access may take a few minutes to activate."
          : "Creator account disabled — the change may take a few minutes to apply.",
      );
    }
  };

  return (
    // `shadow-none`: shadcn's Card hardcodes a drop shadow, and V2.1 depth is
    // structural — a hairline, never a blur. Everything else the primitive
    // renders already resolves to tokens (radius 0, --glass-border, --surface).
    <Card className="p-5 shadow-none">
      <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
        <Clapperboard className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-heading-3 text-themed">Creator account</h2>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-body-sm font-medium text-themed">
            Also use this login as a creator
          </p>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            Film, post, and join campaigns under this same account. You keep full
            brand access — this only adds the creator dashboard. Turning it off
            re-locks the creator pages and never deletes anything.
          </p>
        </div>
        {/* The canonical Toggle, replacing a raw `accent-blue-500` checkbox. */}
        <Toggle
          checked={enabled}
          onChange={handleToggle}
          disabled={saving}
          ariaLabel="Enable creator account"
        />
      </div>

      {enabled && (
        <Link
          href={CREATOR_WORKSPACE_HOME}
          className="mt-4 inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--link)] hover:underline"
        >
          Go to creator dashboard
          <ArrowRight className="h-4 w-4" />
        </Link>
      )}
    </Card>
  );
}
