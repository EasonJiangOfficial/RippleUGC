"use client";

/**
 * Brand leader — per-creator "Daily Discord digest" toggle on the creator-detail
 * page. Turning it on opts this creator into the morning rundown (views, videos,
 * to-dos, roadmap) delivered to their mapped Discord channel. Connecting Discord
 * + mapping channels lives in brand settings (Messaging Integrations); this card
 * only owns the per-creator switch and warns when delivery isn't ready.
 * Backed by /api/brand/creators/[id]/digest.
 */
import { useEffect, useState } from "react";
import { MessageSquare, AlertTriangle } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { useToast } from "@/lib/toast-context";

interface DiscordStatus {
  connected: boolean;
  channelMapped: boolean;
}

export function CreatorDigestToggleCard({ creatorId }: { creatorId: string }) {
  const toast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/brand/creators/${creatorId}/digest`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("load failed"))))
      .then((d: { discordDigestEnabled: boolean; discord?: DiscordStatus }) => {
        if (cancelled) return;
        setEnabled(d.discordDigestEnabled ?? false);
        setDiscord(d.discord ?? null);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [creatorId]);

  const toggle = async (next: boolean) => {
    // Optimistic — revert on failure so the switch never lies about state.
    const prev = enabled;
    setEnabled(next);
    setSaving(true);
    try {
      const res = await fetch(`/api/brand/creators/${creatorId}/digest`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordDigestEnabled: next }),
      });
      if (!res.ok) throw new Error("save failed");
      toast.success(next ? "Daily digest on" : "Daily digest off");
    } catch {
      setEnabled(prev);
      toast.error("Could not update the digest setting");
    } finally {
      setSaving(false);
    }
  };

  const REASON_MSG: Record<string, string> = {
    not_connected: "Connect Discord in Settings → Messaging first.",
    no_channel: "Map a Discord channel for this creator first.",
    send_failed: "Discord didn't accept the message — check the connection.",
  };

  const sendTest = async () => {
    setTesting(true);
    try {
      const res = await fetch(`/api/brand/creators/${creatorId}/digest/test`, {
        method: "POST",
      });
      const d = (await res.json().catch(() => ({}))) as { reason?: string };
      if (res.ok) {
        toast.success("Test digest sent");
      } else {
        toast.error(d.reason ? REASON_MSG[d.reason] ?? "Could not send test" : "Could not send test");
      }
    } catch {
      toast.error("Could not send test");
    } finally {
      setTesting(false);
    }
  };

  if (!loaded) return null;

  return (
    <GlassCard>
      <label className="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={enabled}
          disabled={saving}
          onChange={(e) => toggle(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-themed accent-[var(--color-primary)] disabled:opacity-50"
        />
        <span>
          <span className="flex items-center gap-1.5 text-sm font-medium text-themed">
            <MessageSquare className="h-4 w-4 text-[var(--color-primary)]" />
            Daily Discord digest
          </span>
          <span className="mt-0.5 block text-xs text-themed-dim">
            A morning rundown (views, videos, to-dos, roadmap) sent to this
            creator&apos;s Discord channel each day.
          </span>
        </span>
      </label>
      {enabled && discord && !discord.connected && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-500">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Connect Discord in Settings → Messaging to start sending.
        </p>
      )}
      {enabled && discord?.connected && !discord.channelMapped && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-500">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Map a Discord channel for this creator so the digest has somewhere to
          go.
        </p>
      )}
      {enabled && discord?.connected && discord.channelMapped && (
        <button
          type="button"
          onClick={sendTest}
          disabled={testing}
          className="mt-3 text-xs font-medium text-[var(--color-primary)] hover:underline disabled:opacity-50"
        >
          {testing ? "Sending…" : "Send test digest now"}
        </button>
      )}
    </GlassCard>
  );
}
