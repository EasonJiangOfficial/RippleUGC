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
 * On toggle it POSTs/DELETEs /api/user/enable-creator, then calls
 * `useSession().update()` so the JWT `update` trigger (lib/auth.ts) re-reads
 * the flag immediately — the middleware creator-route wall lifts on the next
 * navigation instead of after the ~5-min role re-check. Optimistic with
 * rollback + toast on failure, mirroring CreatorAlertEmailCard.
 */
import { useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { useToast } from "@/lib/toast-context";
import { Clapperboard, ArrowRight } from "lucide-react";
import { CREATOR_WORKSPACE_HOME } from "@/lib/team/workspace";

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
    try {
      const res = await fetch("/api/user/enable-creator", {
        method: next ? "POST" : "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Failed to update creator account");
        return;
      }
      // Refresh the JWT so the creator surfaces unlock (or re-lock) immediately.
      await update();
      toast.success(
        next
          ? "Creator account enabled — your creator dashboard is ready."
          : "Creator account disabled. Your creator data is untouched.",
      );
    } catch (err) {
      console.error("[CreatorAccountCard] Failed to update:", err);
      toast.error("Failed to update creator account");
    } finally {
      setSaving(false);
    }
  };

  return (
    <GlassCard>
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Clapperboard className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Creator account</h2>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-themed">
            Also use this login as a creator
          </p>
          <p className="text-xs text-themed-muted mt-0.5">
            Film, post, and join campaigns under this same account. You keep full
            brand access — this only adds the creator dashboard. Turning it off
            re-locks the creator pages and never deletes anything.
          </p>
        </div>
        <input
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={(e) => handleToggle(e.target.checked)}
          aria-label="Enable creator account"
          className="h-5 w-5 shrink-0 cursor-pointer accent-blue-500 disabled:opacity-50"
        />
      </div>

      {enabled && (
        <Link
          href={CREATOR_WORKSPACE_HOME}
          className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline"
        >
          Go to creator dashboard
          <ArrowRight className="h-4 w-4" />
        </Link>
      )}
    </GlassCard>
  );
}
