"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/Button";
import { isFullAdminRole } from "@/lib/admin/surfaces";

/**
 * Under a Boosted post's Snapchat target: Ripple's own settlement sentence
 * (a post Snapchat never posted, lib/swello/snapchat-not-landed.ts), and for a
 * full admin only, "Refund Snapchat credits" for a post Snapchat posted but
 * hides (limited reach). The admin route refunds the share once; a creator
 * never sees the button, and the route refuses them anyway.
 */
export function SnapchatTargetNote({ postId, target, onRefunded }: {
  postId: string;
  target: { id: string; providerNote?: string | null; shareRefunded?: boolean };
  onRefunded?: () => void | Promise<void>;
}) {
  const { data: session } = useSession();
  const admin = isFullAdminRole((session?.user as { adminRole?: string } | undefined)?.adminRole);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refunded = done || target.shareRefunded === true;
  if (!target.providerNote && !admin) return null;

  async function refund() {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/admin/posts/${encodeURIComponent(postId)}/snapchat-refund`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetId: target.id }) });
      const body = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) { setError(body.error ?? "The refund did not go through. Try again."); return; }
      setDone(true);
      await onRefunded?.();
    } catch {
      setError("The refund did not go through. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex basis-full flex-col items-start gap-1.5" data-testid="snapchat-target-note">
      {target.providerNote && <p className="text-xs text-themed-muted">{target.providerNote}</p>}
      {admin && (
        refunded
          ? <p className="text-xs font-medium text-themed-dim">Snapchat credits refunded.</p>
          : <Button variant="secondary" size="sm" isLoading={busy} disabled={busy} onClick={refund}>Refund Snapchat credits</Button>
      )}
      {error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>}
    </div>
  );
}
