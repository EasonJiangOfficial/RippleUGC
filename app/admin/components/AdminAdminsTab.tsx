"use client";

/**
 * AdminAdminsTab — WHO IS AN ADMIN, AND WHAT MAY THEY DO.
 *
 * Owner, verbatim (2026-08-26): *"allow me to create admin accounts with
 * different priveledges"*, and the concrete role that prompted it: *"make a
 * separate type of admin account only for the partner, managing boosted
 * campaigns, attaching social media accounts"*.
 *
 * ═══ ONLY A FULL ADMIN SEES THIS ═══════════════════════════════════════════
 * Every call this screen makes goes to /api/admin/admins, which is guarded by
 * `requireAdmin()` with NO capability. A scoped admin reaching the tab gets a
 * 403 and an error banner, never a working form: there is no capability that
 * unlocks granting capabilities, by design, or the scoping would be
 * decorative.
 *
 * ═══ THE FORM SENDS THE WHOLE SET, NOT A DELTA ═════════════════════════════
 * The ticked boxes ARE the stored list. A revoke is a shorter array, so there
 * is no separate "remove" call that can be forgotten, and no way for the
 * screen and the row to disagree about what was intended.
 */
import { useCallback, useEffect, useState } from "react";
import { Shield, UserPlus } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  ADMIN_CAPABILITIES,
  ADMIN_CAPABILITY_LABELS,
  PARTNER_ADMIN_CAPABILITIES,
  type AdminCapability,
} from "@/lib/admin/capabilities";

interface AdminRow {
  id: string;
  email: string | null;
  name: string | null;
  adminRole: string;
  capabilities: AdminCapability[];
}

export function AdminAdminsTab() {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const [newEmail, setNewEmail] = useState("");
  const [newCaps, setNewCaps] = useState<AdminCapability[]>([
    ...PARTNER_ADMIN_CAPABILITIES,
  ]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/admins", { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load the admin accounts.");
        return;
      }
      const data = await res.json();
      setAdmins(Array.isArray(data.admins) ? data.admins : []);
    } catch {
      setError("Could not load the admin accounts.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (body: Record<string, unknown>, key: string) => {
      setSavingId(key);
      setError(null);
      try {
        const res = await fetch("/api/admin/admins", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setError((data as { error?: string }).error ?? "Could not save that.");
          return false;
        }
        await load();
        return true;
      } catch {
        setError("Could not save that.");
        return false;
      } finally {
        setSavingId(null);
      }
    },
    [load],
  );

  const toggle = (caps: AdminCapability[], cap: AdminCapability) =>
    caps.includes(cap) ? caps.filter((c) => c !== cap) : [...caps, cap];

  return (
    <div className="space-y-4" data-testid="admin-admins-tab">
      <Card className="p-4">
        <div className="flex items-center gap-2">
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          <h2 className="font-medium">Add an admin account</h2>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          The account must already exist. Tick what it may do. An account with
          nothing ticked and no full-admin flag is not an admin at all.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="partner@example.com"
            data-testid="admin-admins-email"
            className="border-border bg-background h-9 min-w-[16rem] flex-1 border px-3 text-sm"
          />
          <button
            type="button"
            data-testid="admin-admins-partner-preset"
            onClick={() => setNewCaps([...PARTNER_ADMIN_CAPABILITIES])}
            className="border-border hover:bg-muted rounded-full border px-3 py-1 text-xs"
          >
            Partner preset
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-3">
          {ADMIN_CAPABILITIES.map((cap) => (
            <label key={cap} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={newCaps.includes(cap)}
                onChange={() => setNewCaps((c) => toggle(c, cap))}
                data-testid={`admin-admins-new-${cap}`}
              />
              {ADMIN_CAPABILITY_LABELS[cap]}
            </label>
          ))}
        </div>
        <button
          type="button"
          data-testid="admin-admins-create"
          disabled={savingId === "new" || newEmail.trim() === ""}
          onClick={() => {
            void save(
              { email: newEmail.trim(), capabilities: newCaps, fullAdmin: false },
              "new",
            ).then((ok) => {
              if (ok) setNewEmail("");
            });
          }}
          className="border-border hover:bg-muted mt-3 rounded-full border px-3 py-1 text-xs disabled:opacity-50"
        >
          Grant access
        </button>
      </Card>

      {error && (
        <Card className="p-3 text-sm text-[var(--color-danger)]" data-testid="admin-admins-error">
          {error}
        </Card>
      )}

      {loading ? (
        <Card className="text-muted-foreground p-8 text-center text-sm">Loading…</Card>
      ) : admins.length === 0 ? (
        <Card className="text-muted-foreground p-8 text-center text-sm">
          No admin accounts yet.
        </Card>
      ) : (
        <div className="space-y-2">
          {admins.map((a) => {
            const full = a.adminRole === "ADMIN";
            return (
              <Card key={a.id} className="p-4" data-testid={`admin-admins-row-${a.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 truncate font-medium">
                      {full && <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      {a.email ?? a.id}
                    </p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {full
                        ? "Full admin. Reaches everything, including this screen."
                        : "Scoped admin. Reaches only what is ticked."}
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid={`admin-admins-revoke-${a.id}`}
                    disabled={savingId === a.id}
                    onClick={() =>
                      void save({ userId: a.id, capabilities: [], fullAdmin: false }, a.id)
                    }
                    className="border-border hover:bg-muted shrink-0 rounded-full border px-3 py-1 text-xs disabled:opacity-50"
                  >
                    Revoke all access
                  </button>
                </div>
                {!full && (
                  <div className="mt-3 flex flex-wrap gap-3">
                    {ADMIN_CAPABILITIES.map((cap) => (
                      <label key={cap} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={a.capabilities.includes(cap)}
                          disabled={savingId === a.id}
                          onChange={() =>
                            void save(
                              { userId: a.id, capabilities: toggle(a.capabilities, cap) },
                              a.id,
                            )
                          }
                          data-testid={`admin-admins-${a.id}-${cap}`}
                        />
                        {ADMIN_CAPABILITY_LABELS[cap]}
                      </label>
                    ))}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
