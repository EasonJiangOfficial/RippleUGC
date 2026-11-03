"use client";

/**
 * Shareable staff-invite LINK panel — shown on the unified team card for both
 * the brand (/brand/team) and community (/community/team) surfaces. The org is
 * resolved server-side by the link API; this component only needs the API base
 * ("/api/brand/team" or "/api/community/team") and appends "/invite-link".
 *
 * OWNER or MANAGER only (the link routes gate on requireTeamInviteManager —
 * the true OWNER or a real MANAGER membership). Lets them generate one reusable
 * link per role (Manager / Editor / VA), copy it, see its use count + expiry,
 * and revoke it. Regenerating a role's link revokes the prior one server-side.
 * MONEY-FREE: a link only grants a staff seat.
 */
import { useCallback, useEffect, useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/SelectField";
import { Link2, Copy, Check, Trash2 } from "lucide-react";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";
import { READ_ONLY_SESSION_CODE } from "@/lib/community/mutation-guard";

/** The preview wall's 403 reads as a fault; say what to do instead. */
const readOnlyOr = (data: { code?: string; error?: string }, fallback: string) =>
  data.code === READ_ONLY_SESSION_CODE
    ? "Exit the preview to change invite links."
    : (data.error ?? fallback);

interface InviteLink {
  id: string;
  role: string;
  token: string;
  url: string;
  useCount: number;
  maxUses: number | null;
  expiresAt: string | null;
  createdAt: string;
}

const ROLE_LABEL: Record<string, string> = {
  MANAGER: "Manager",
  EDITOR: "Editor",
  VA: "VA",
};

export function ShareableInviteLink({ apiBase }: { apiBase: string }) {
  const endpoint = `${apiBase}/invite-link`;
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [role, setRole] = useState("MANAGER");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const armTimeout = useUnmountSafeTimeout();

  const load = useCallback(async () => {
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        setLinks(data.links ?? []);
      }
    } catch {
      // zero-state renders
    }
  }, [endpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const generate = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(readOnlyOr(data, "Could not generate link"));
        return;
      }
      await load();
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(readOnlyOr(data, "Could not revoke link"));
        return;
      }
      await load();
    } catch {
      setError("Network error");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (link: InviteLink) => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopiedId(link.id);
      armTimeout(() => setCopiedId((c) => (c === link.id ? null : c)), 2000);
    } catch {
      setError("Could not copy. Select and copy the link manually.");
    }
  };

  return (
    <GlassCard>
      <div className="mb-4 flex items-start gap-2.5 border-b border-themed pb-4">
        <Link2 className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim" />
        <div>
          <h2 className="text-body-sm text-themed">
            Shareable invite link
          </h2>
          <p className="text-xs text-themed-muted">
            Generate a link for a role and share it. Anyone who opens it can
            register and join as that role. Regenerating replaces the old link.
          </p>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SelectField
          value={role}
          onValueChange={setRole}
          options={[
            { value: "MANAGER", label: "Manager" },
            { value: "EDITOR", label: "Editor" },
            { value: "VA", label: "VA" },
          ]}
          className="w-40"
          aria-label="Invite link role"
        />
        <Button size="sm" onClick={generate} isLoading={busy} disabled={busy}>
          <Link2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Generate link
        </Button>
      </div>

      {error && (
        <p className="mb-3 text-sm text-[var(--color-danger)]">{error}</p>
      )}

      {links.length === 0 ? (
        <p className="text-body-sm text-themed-muted">
          No active links yet. Generate one above.
        </p>
      ) : (
        <div className="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]">
          {links.map((link) => (
            <div
              key={link.id}
              className="flex flex-col gap-2 px-2 py-3 transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] sm:flex-row sm:items-center"
            >
              <span className="rounded-full bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-2.5 py-1 text-xs font-semibold text-[var(--color-primary)]">
                {ROLE_LABEL[link.role] ?? link.role}
              </span>
              <input
                readOnly
                value={link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="glass-input h-9 min-w-0 flex-1 px-2 font-mono text-mono-data text-themed"
              />
              <div className="flex items-center gap-2">
                <span className="nums whitespace-nowrap font-mono text-mono-data text-themed-muted">
                  {link.useCount}
                  {link.maxUses != null ? `/${link.maxUses}` : ""} used
                </span>
                <button
                  type="button"
                  onClick={() => copy(link)}
                  className="rounded-lg p-1.5 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed-muted hover:text-themed"
                  title="Copy link"
                  aria-label="Copy link"
                >
                  {copiedId === link.id ? (
                    <Check className="h-4 w-4 text-[var(--color-success)]" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => revoke(link.id)}
                  disabled={busy}
                  className="rounded-lg p-1.5 text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] disabled:opacity-50"
                  title="Revoke link"
                  aria-label="Revoke link"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
              {link.expiresAt && (
                <span className="nums font-mono text-mono-data text-themed-dim">
                  Expires{" "}
                  {new Date(link.expiresAt).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                  })}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </GlassCard>
  );
}
