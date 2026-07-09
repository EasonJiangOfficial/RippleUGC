"use client";

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Loader2, UserPlus, X } from "lucide-react";
import { useToast } from "@/lib/toast-context";

interface PendingInvite {
  id: string;
  vaEmail: string;
  expiresAt: string;
}

export function VaInviteCard({
  invites,
  onChanged,
}: {
  invites: PendingInvite[];
  onChanged?: () => void;
}) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ultra/va-invites", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not send invite");
        return;
      }
      toast.success(`Invite sent to ${data.invite?.vaEmail ?? email}`);
      setEmail("");
      onChanged?.();
    } catch {
      toast.error("Could not send invite");
    } finally {
      setSubmitting(false);
    }
  };

  const revoke = async (inviteId: string) => {
    if (revokingId) return;
    setRevokingId(inviteId);
    try {
      const res = await fetch("/api/ultra/va-invites", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inviteId }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Could not revoke invite");
        return;
      }
      toast.success("Invite revoked");
      onChanged?.();
    } catch {
      toast.error("Could not revoke invite");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <GlassCard className="max-w-lg mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15">
          <UserPlus className="h-5 w-5 text-indigo-500" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-themed">Invite your VA</h3>
          <p className="text-sm text-themed-muted">They'll manage your posting and warmup schedule.</p>
        </div>
      </div>
      <form onSubmit={(e) => void submit(e)} className="flex gap-2 mb-4">
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="va@example.com"
          className="flex-1 rounded-xl border border-themed bg-transparent px-3 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
        />
        <Button type="submit" disabled={submitting} className="bg-indigo-600 hover:bg-indigo-500 shrink-0">
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Send"}
        </Button>
      </form>
      {invites.length > 0 && (
        <div className="rounded-xl border border-themed/60 divide-y divide-themed/40">
          {invites.map((inv) => (
            <div key={inv.id} className="px-3 py-2.5 text-sm flex items-center justify-between gap-3">
              <span className="text-themed truncate">{inv.vaEmail}</span>
              <span className="flex items-center gap-2 shrink-0">
                <span className="text-themed-dim text-xs">
                  Expires {new Date(inv.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </span>
                <button
                  type="button"
                  onClick={() => void revoke(inv.id)}
                  disabled={revokingId !== null}
                  aria-label={`Revoke invite for ${inv.vaEmail}`}
                  title="Revoke invite"
                  className="rounded-md p-1 text-themed-dim hover:text-red-500 hover:bg-red-500/10 disabled:opacity-50"
                >
                  {revokingId === inv.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <X className="h-3.5 w-3.5" />
                  )}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}
