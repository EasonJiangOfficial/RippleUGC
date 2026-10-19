"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/Button";
import { isFullAdminRole } from "@/lib/admin/surfaces";
import { READ_ONLY_PREVIEW_MESSAGE, READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";

/**
 * Under a Boosted post's Snapchat target: Ripple's own settlement sentence
 * (a post Snapchat never posted, lib/swello/snapchat-not-landed.ts), and for a
 * full admin only, "Refund Snapchat credits" for a post Snapchat posted but
 * hides (limited reach), shown once the target is PUBLISHED (the route refuses
 * an unposted one). The admin route refunds the share once; a creator never
 * sees the button, and the route refuses them anyway. Under View-as the
 * read-only wall refuses the POST, and the reason is shown as such.
 */
export function SnapchatTargetNote({ postId, target, onRefunded }: {
  postId: string;
  target: { id: string; status?: string; providerNote?: string | null; shareRefunded?: boolean };
  onRefunded?: () => void | Promise<void>;
}) {
  const { data: session } = useSession();
  const admin = isFullAdminRole((session?.user as { adminRole?: string } | undefined)?.adminRole);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refunded = done || target.shareRefunded === true;
  // An unposted target either goes out or is refunded by the stale rule.
  const control = admin && (refunded || target.status === "PUBLISHED");
  if (!target.providerNote && !control) return null;

  async function refund() {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/admin/posts/${encodeURIComponent(postId)}/snapchat-refund`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetId: target.id }) });
      const body = await res.json().catch(() => ({})) as { error?: string; code?: string };
      if (!res.ok) { setError(body.code === READ_ONLY_SESSION_CODE ? READ_ONLY_PREVIEW_MESSAGE : body.error ?? "The refund did not go through. Try again."); return; }
      setDone(true);
      await onRefunded?.();
    } catch {
      setError("The refund did not go through. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex basis-full flex-col items-start gap-1.5" data-testid="snapchat-target-note">
      {target.providerNote && <p className="text-xs text-themed-muted">{target.providerNote}</p>}
      {control && (
        refunded
          ? <p className="text-xs font-medium text-themed-dim">Snapchat credits refunded.</p>
          : <Button variant="secondary" size="sm" isLoading={busy} disabled={busy} onClick={refund}>Refund Snapchat credits</Button>
      )}
      {error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>}
    </div>
  );
}
