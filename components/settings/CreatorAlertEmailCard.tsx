"use client";

/**
 * Org-account toggle for the nightly creator-alert digest email
 * (worker/creator-trend-alerts.ts). Renders ONLY for the org account itself
 * (session role BRAND — brands and communities alike): the toggle persists
 * User.emailOnCreatorAlerts via PATCH /api/user/profile, which the digest
 * fan-out honors for the org account email. Team members manage their OWN
 * per-membership toggle on the team page instead, so showing this to a
 * delegated leader would flip a flag the digest never reads for them.
 *
 * Mirrors the optimistic toggle pattern of the email-notification prefs in
 * app/settings/page.tsx (PR #321): flip immediately, roll back + toast on
 * failure.
 */
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Card } from "@/components/shadcn/card";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { Bell } from "lucide-react";

export function CreatorAlertEmailCard() {
  const { data: session } = useSession();
  const toast = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  const isOrgAccount =
    (session?.user as { role?: string } | undefined)?.role === "BRAND";

  useEffect(() => {
    if (!isOrgAccount) return;
    let cancelled = false;
    fetch("/api/user/profile")
      .then(async (r) => {
        if (!r.ok) throw new Error(`Profile API ${r.status}`);
        return r.json();
      })
      .then((data: { emailOnCreatorAlerts?: boolean }) => {
        if (!cancelled) setEnabled(data.emailOnCreatorAlerts ?? true);
      })
      .catch((err) => {
        console.error("[CreatorAlertEmailCard] Failed to load:", err);
        if (!cancelled) {
          toast.error("Failed to load email preferences");
          setEnabled(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // toast is stable from context; re-running on identity churn would refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOrgAccount]);

  if (!isOrgAccount) return null;

  const handleToggle = async (next: boolean) => {
    const prev = enabled;
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailOnCreatorAlerts: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Failed to update preference");
        setEnabled(prev);
      }
    } catch (err) {
      console.error("[CreatorAlertEmailCard] Failed to update:", err);
      toast.error("Failed to update preference");
      setEnabled(prev);
    } finally {
      setSaving(false);
    }
  };

  return (
    // `shadow-none`: shadcn's Card hardcodes a drop shadow, and V2.1 depth is
    // structural — a hairline, never a blur. Everything else the primitive
    // renders already resolves to tokens (radius 0, --glass-border, --surface).
    <Card className="p-5 shadow-none">
      <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
        <Bell className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-heading-3 text-themed">Email notifications</h2>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-body-sm font-medium text-themed">
            Creator alert emails
          </p>
          <p className="mt-0.5 text-body-sm text-themed-muted">
            A daily digest when performance alerts fire for creators in your
            workspace. Team members control their own copy on the team page.
          </p>
        </div>
        {/* The canonical Toggle. This was a raw `accent-blue-500` checkbox —
            the one control on the page that ignored the switch every other
            preference in Settings uses. */}
        <Toggle
          checked={enabled ?? true}
          onChange={handleToggle}
          disabled={saving || enabled === null}
          ariaLabel="Creator alert emails"
        />
      </div>
    </Card>
  );
}
