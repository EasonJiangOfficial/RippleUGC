"use client";

/**
 * AdminAdminsTab — WHO IS AN ADMIN, AND WHAT MAY THEY DO.
 *
 * Owner, verbatim (2026-08-26): *"allow me to create admin accounts with
 * different priveledges"*. And (2026-08-27): *"theres way more settings in
 * admin pannel that need to be accounted for … toggles and management for all
 * admin pages and toggles"* + *"pages as a higher level thing in case I dont
 * want some admins to see certain pages entirely"*.
 *
 * ═══ ONLY A FULL ADMIN SEES THIS ═══════════════════════════════════════════
 * Every call this screen makes goes to /api/admin/admins, which is guarded by
 * `requireAdmin()` with NO grant. A scoped admin reaching the tab gets a 403
 * and an error banner, never a working form: there is no grant that unlocks
 * granting, by design, or the scoping would be decorative. `page:admins` is
 * not even in ADMIN_GRANTS, so it is unstorable.
 *
 * ═══ THE FORM SENDS THE WHOLE SET, NOT A DELTA ═════════════════════════════
 * The ticked boxes ARE the stored list. A revoke is a shorter array, so there
 * is no separate "remove" call that can be forgotten.
 *
 * ═══ WHY IT IS NOT 28 CHECKBOXES ═══════════════════════════════════════════
 * Resting state is three preset buttons and five COLLAPSED groups. Money and
 * account-reaching grants sit in their own danger section, collapsed, and
 * ticking a new one arms a confirm. A surface's ACTION toggles only appear once
 * its page is ticked, and un-ticking the page clears them — mirroring
 * `sanitizeGrants`'s orphan rule, so the screen can never show a state the
 * server would silently drop.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronRight, Shield, UserPlus } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  ADMIN_GRANTS,
  ADMIN_GRANT_LABELS,
  ADMIN_GRANT_PRESETS,
  ADMIN_SURFACES,
  ADMIN_SURFACE_IDS,
  RETIRED_ADMIN_SURFACES,
  GRANT_IS_SENSITIVE,
  SUPPORT_PRESET,
  sanitizeGrants,
  surfaceOfGrant,
  type AdminGrant,
  type AdminSurfaceGroup,
  type AdminSurfaceId,
} from "@/lib/admin/surfaces";

interface AdminRow {
  id: string;
  email: string | null;
  name: string | null;
  adminRole: string;
  capabilities: AdminGrant[];
}

const GROUP_LABELS: Record<AdminSurfaceGroup, string> = {
  growth: "Growth",
  content: "Content",
  editors: "Editors",
  ops: "Operations",
  money: "Money",
};

const GROUP_ORDER: AdminSurfaceGroup[] = ["growth", "content", "editors", "ops", "money"];

/** Grantable surfaces, in registry order, grouped for the collapsed rows. */
const GRANTABLE: AdminSurfaceId[] = ADMIN_SURFACE_IDS.filter(
  (id) => ADMIN_SURFACES[id].grantable && !RETIRED_ADMIN_SURFACES.has(id),
);

function surfaceGrants(id: AdminSurfaceId): AdminGrant[] {
  return [
    `page:${id}` as AdminGrant,
    ...ADMIN_SURFACES[id].actions.map((a) => `${id}.${a}` as AdminGrant),
  ];
}

/** "2 pages · no money" — enough to audit a row without expanding it. */
function summarise(grants: readonly AdminGrant[]): string {
  const pages = grants.filter((g) => g.startsWith("page:")).length;
  const money = grants.filter((g) => GRANT_IS_SENSITIVE[g]).length;
  const pageWord = `${pages} page${pages === 1 ? "" : "s"}`;
  return money === 0
    ? `${pageWord} · no money`
    : `${pageWord} · ${money} sensitive grant${money === 1 ? "" : "s"}`;
}

/**
 * The editor for one account's grant set. Whole-set semantics: `onChange`
 * always receives the complete list, already sanitised, so the screen and the
 * server can never disagree about what was intended.
 */
function GrantEditor({
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  value: readonly AdminGrant[];
  onChange: (next: AdminGrant[]) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");

  const held = useMemo(() => new Set(value), [value]);

  const set = (grant: AdminGrant, on: boolean) => {
    const next = new Set(held);
    if (on) next.add(grant);
    else {
      next.delete(grant);
      // Un-ticking a page clears its actions, exactly as sanitizeGrants would.
      if (grant.startsWith("page:")) {
        for (const g of surfaceGrants(surfaceOfGrant(grant))) next.delete(g);
      }
    }
    onChange(sanitizeGrants([...next]));
  };

  const q = query.trim().toLowerCase();
  const matches = (id: AdminSurfaceId) =>
    q === "" ||
    ADMIN_SURFACES[id].label.toLowerCase().includes(q) ||
    surfaceGrants(id).some((g) => ADMIN_GRANT_LABELS[g].toLowerCase().includes(q));

  const sensitiveNow = ADMIN_GRANTS.filter((g) => GRANT_IS_SENSITIVE[g] && held.has(g));

  return (
    <div className="space-y-3" data-testid={`${idPrefix}-grants`}>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a page…"
        data-testid={`${idPrefix}-search`}
        className="border-border bg-background h-8 w-full border px-2 text-xs"
      />

      {GROUP_ORDER.map((group) => {
        const ids = GRANTABLE.filter(
          (id) => ADMIN_SURFACES[id].group === group && matches(id),
        );
        if (ids.length === 0) return null;
        const on = ids.filter((id) => held.has(`page:${id}` as AdminGrant)).length;
        const expanded = open[group] === true || q !== "";
        return (
          <div key={group} className="border-border border">
            <button
              type="button"
              onClick={() => setOpen((o) => ({ ...o, [group]: !expanded }))}
              data-testid={`${idPrefix}-group-${group}`}
              className="hover:bg-muted flex w-full items-center justify-between px-3 py-2 text-left text-xs"
            >
              <span className="flex items-center gap-1.5">
                <ChevronRight
                  className={`h-3 w-3 transition-transform ${expanded ? "rotate-90" : ""}`}
                  aria-hidden="true"
                />
                {GROUP_LABELS[group]}
              </span>
              <span className="text-muted-foreground">
                {on} of {ids.length}
              </span>
            </button>

            {expanded && (
              <div className="space-y-2 px-3 pb-3">
                {ids.map((id) => {
                  const page = `page:${id}` as AdminGrant;
                  const pageOn = held.has(page);
                  return (
                    <div key={id}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={pageOn}
                          disabled={disabled}
                          onChange={(e) => set(page, e.target.checked)}
                          data-testid={`${idPrefix}-${page}`}
                        />
                        <span>{ADMIN_SURFACES[id].label}</span>
                        {GRANT_IS_SENSITIVE[page] && (
                          <span className="rounded-full border border-[var(--color-danger)] px-1.5 text-[10px] uppercase text-[var(--color-danger)]">
                            money
                          </span>
                        )}
                      </label>

                      {/* Actions appear only once the page is on. */}
                      {pageOn &&
                        ADMIN_SURFACES[id].actions.map((a) => {
                          const g = `${id}.${a}` as AdminGrant;
                          return (
                            <label
                              key={g}
                              className="mt-1 ml-6 flex items-center gap-2 text-xs"
                            >
                              <input
                                type="checkbox"
                                checked={held.has(g)}
                                disabled={disabled}
                                onChange={(e) => set(g, e.target.checked)}
                                data-testid={`${idPrefix}-${g}`}
                              />
                              <span>{ADMIN_GRANT_LABELS[g]}</span>
                              {GRANT_IS_SENSITIVE[g] && (
                                <span className="text-[var(--color-danger)]">•</span>
                              )}
                            </label>
                          );
                        })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {sensitiveNow.length > 0 && (
        <p
          className="flex items-start gap-1.5 text-xs text-[var(--color-danger)]"
          data-testid={`${idPrefix}-sensitive-notice`}
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <span>
            These pages move or configure real money, or reach a person&rsquo;s
            account: {sensitiveNow.map((g) => ADMIN_GRANT_LABELS[g]).join(", ")}.
          </span>
        </p>
      )}
    </div>
  );
}

export function AdminAdminsTab() {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const [newEmail, setNewEmail] = useState("");
  const [newCaps, setNewCaps] = useState<AdminGrant[]>([...SUPPORT_PRESET]);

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

  /**
   * Newly-ticked sensitive grants get an explicit confirm naming them. An
   * accidental click that hands someone the escrow break-glass should cost one
   * extra keystroke.
   */
  const confirmSensitive = (before: readonly AdminGrant[], after: readonly AdminGrant[]) => {
    const added = after.filter((g) => GRANT_IS_SENSITIVE[g] && !before.includes(g));
    if (added.length === 0) return true;
    return window.confirm(
      `This grants access to money or to a person's account:\n\n` +
        added.map((g) => `• ${ADMIN_GRANT_LABELS[g]}`).join("\n") +
        `\n\nGrant it?`,
    );
  };

  return (
    <div className="space-y-4" data-testid="admin-admins-tab">
      <Card className="p-4">
        <div className="flex items-center gap-2">
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          <h2 className="font-medium">Add an admin account</h2>
        </div>
        <p className="text-muted-foreground mt-1 text-xs">
          The account must already exist. Tick the pages it may see. An account
          with nothing ticked and no full-admin flag is not an admin at all.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="teammate@example.com"
            data-testid="admin-admins-email"
            className="border-border bg-background h-9 min-w-[16rem] flex-1 border px-3 text-sm"
          />
          {ADMIN_GRANT_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              data-testid={`admin-admins-${p.id}-preset`}
              onClick={() => setNewCaps([...p.grants])}
              className="border-border hover:bg-muted rounded-full border px-3 py-1 text-xs"
            >
              {p.label} preset
            </button>
          ))}
        </div>
        <div className="mt-3">
          <GrantEditor
            value={newCaps}
            onChange={setNewCaps}
            idPrefix="admin-admins-new"
          />
        </div>
        <p className="text-muted-foreground mt-2 text-xs">{summarise(newCaps)}</p>
        <button
          type="button"
          data-testid="admin-admins-create"
          disabled={savingId === "new" || newEmail.trim() === ""}
          onClick={() => {
            if (!confirmSensitive([], newCaps)) return;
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
            const held = sanitizeGrants(a.capabilities);
            return (
              <Card key={a.id} className="p-4" data-testid={`admin-admins-row-${a.id}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 truncate font-medium">
                      {full && <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                      {a.email ?? a.id}
                    </p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {full ? "Full access. Reaches everything, including this screen." : summarise(held)}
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
                  <div className="mt-3">
                    <GrantEditor
                      value={held}
                      disabled={savingId === a.id}
                      idPrefix={`admin-admins-${a.id}`}
                      onChange={(next) => {
                        if (!confirmSensitive(held, next)) return;
                        void save({ userId: a.id, capabilities: next }, a.id);
                      }}
                    />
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
