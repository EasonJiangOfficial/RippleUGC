"use client";

/**
 * Leader-facing VA management: invite VA staff and assign org creators to them.
 *
 * Rendered on the VAs tab of the unified Team page for both org kinds
 * (/brand/team and /community/team). BOTH endpoints differ per org kind and
 * BOTH must be passed by the lens:
 *   - `inviteEndpoint` — the org's own team-invite API, which auto-provisions
 *     the coaching account;
 *   - `assignEndpoint` — the org's VA↔creator assignment API.
 *
 * ⚠️ `assignEndpoint` used to be a hardcoded `/api/brand/team/va-assignments`
 * for both lenses. That route resolves its org with `requireBrandSession()`,
 * which is brand-PREFERRED — so on /community/team?tab=vas a leader who also
 * holds a brand seat saw the BRAND's VA roster here, under the COMMUNITY's
 * overview, and "Assign" wrote against the brand roster. The community lens now
 * passes /api/community/team/va-assignments. The default stays on the brand
 * route so standalone brand callers are unchanged.
 *
 * MONEY-FREE: shows only names/emails — never pay/payout.
 */
import { useCallback, useEffect, useState } from "react";
import { Plus, X, UserPlus } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { VaShiftEditor } from "@/components/va/VaShiftEditor";

interface Person {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
}

interface Assignment {
  vaUserId: string;
  creatorUserId: string;
}

interface VaData {
  vas: Person[];
  creators: Person[];
  assignments: Assignment[];
  maxPerVa: number;
}

export function VaManager({
  inviteEndpoint,
  assignEndpoint = "/api/brand/team/va-assignments",
  // When true (e.g. folded onto the unified team page, which already renders
  // its own invite card), hide ONLY this component's internal invite form —
  // the VA roster + creator assignment UI stays intact. Defaults to false so
  // standalone callers are unchanged.
  hideInvite = false,
  // True on the unified Team page's VAs tab, whose tab label and the
  // overview above it already name the subject — this component's own <h1>
  // would be the second one on the page. Drops the heading + blurb only; the
  // roster and assignment UI are untouched. Defaults false for standalone use.
  hideHeader = false,
}: {
  inviteEndpoint: string;
  assignEndpoint?: string;
  hideInvite?: boolean;
  hideHeader?: boolean;
}) {
  const [data, setData] = useState<VaData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(assignEndpoint);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [assignEndpoint]);

  useEffect(() => {
    void load();
  }, [load]);

  const inviteVa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(inviteEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          name: inviteName.trim() || undefined,
          role: "VA",
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? "Could not invite VA");
      setInviteEmail("");
      setInviteName("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not invite VA");
    } finally {
      setBusy(false);
    }
  };

  const assign = async (vaUserId: string, creatorUserId: string) => {
    if (!creatorUserId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(assignEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vaUserId, creatorUserId }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? "Could not assign");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not assign");
    } finally {
      setBusy(false);
    }
  };

  const unassign = async (creatorUserId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(assignEndpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorUserId }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.error ?? "Could not unassign");
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not unassign");
    } finally {
      setBusy(false);
    }
  };

  if (data === null && !error) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const creatorById = new Map((data?.creators ?? []).map((c) => [c.userId, c]));
  // A creator is available to assign only if not already linked to ANY VA
  // (creatorUserId is globally unique — one VA per creator).
  const assignedCreatorIds = new Set(
    (data?.assignments ?? []).map((a) => a.creatorUserId),
  );
  const availableCreators = (data?.creators ?? []).filter(
    (c) => !assignedCreatorIds.has(c.userId),
  );

  return (
    <div className="space-y-6">
      {!hideHeader && (
        <div>
          <h1 className="text-heading-3 text-themed">Virtual assistants</h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Invite a VA and assign the creators whose posting &amp; warmup
            schedules they manage. A VA only ever sees their assigned creators,
            never money.
          </p>
        </div>
      )}
      {hideHeader && (
        <h2 className="text-caption text-themed">
          Creator assignments
        </h2>
      )}

      {error && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-4 py-2 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}

      {/* Invite — hidden when folded onto the unified team page. */}
      {!hideInvite && (
        <GlassCard className="space-y-3">
          <h2 className="flex items-center gap-1.5 text-caption text-themed">
            <UserPlus className="h-4 w-4" /> Invite a VA
          </h2>
          <form onSubmit={inviteVa} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              placeholder="va@email.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              className="flex-1 rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)]"
            />
            <input
              type="text"
              placeholder="Name (optional)"
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              className="rounded-md border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed outline-none focus:border-[var(--color-primary)] sm:w-48"
            />
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
            >
              Invite
            </button>
          </form>
        </GlassCard>
      )}

      {/* VA roster + assignments */}
      {(data?.vas ?? []).length === 0 ? (
        <GlassCard className="py-8 text-center">
          <p className="text-sm text-[var(--glass-text-muted)]">
            {hideInvite
              ? "No VAs yet. Invite one on the Roster tab to get started."
              : "No VAs yet. Invite one above to get started."}
          </p>
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {data!.vas.map((va) => {
            const myCreatorIds = data!.assignments
              .filter((a) => a.vaUserId === va.userId)
              .map((a) => a.creatorUserId);
            const atCap = myCreatorIds.length >= data!.maxPerVa;
            return (
              <GlassCard key={va.userId} className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-themed">
                      {va.name ?? va.email}
                    </p>
                    <p className="truncate text-xs text-[var(--glass-text-muted)]">
                      {va.email}
                    </p>
                  </div>
                  <span className="text-xs text-[var(--glass-text-dim)]">
                    {myCreatorIds.length}/{data!.maxPerVa} creators
                  </span>
                </div>

                {/* Assigned creators */}
                <div className="flex flex-wrap gap-2">
                  {myCreatorIds.length === 0 ? (
                    <span className="text-xs text-[var(--glass-text-muted)]">
                      No creators assigned.
                    </span>
                  ) : (
                    myCreatorIds.map((cid) => {
                      const c = creatorById.get(cid);
                      return (
                        <span
                          key={cid}
                          className="flex items-center gap-1 rounded-lg bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed"
                        >
                          {c?.name ?? c?.email ?? cid}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => unassign(cid)}
                            className="text-[var(--glass-text-dim)] hover:text-[var(--color-danger)] disabled:opacity-50"
                            aria-label="Unassign creator"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })
                  )}
                </div>

                {/* Add a creator */}
                {!atCap && availableCreators.length > 0 && (
                  <div className="flex items-center gap-2">
                    <Plus className="h-3.5 w-3.5 text-[var(--glass-text-muted)]" />
                    <select
                      disabled={busy}
                      defaultValue=""
                      onChange={(e) => {
                        const v = e.target.value;
                        e.target.value = "";
                        if (v) void assign(va.userId, v);
                      }}
                      className="rounded-lg border border-[var(--glass-border)] bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed outline-none"
                    >
                      <option value="" disabled>
                        Assign a creator…
                      </option>
                      {availableCreators.map((c) => (
                        <option key={c.userId} value={c.userId}>
                          {c.name ?? c.email}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {atCap && (
                  <p className="text-xs text-[var(--glass-text-dim)]">
                    At the {data!.maxPerVa}-creator limit.
                  </p>
                )}

                {/* Per-VA shift editor — brand managers set their own VAs'
                    working hours (Ultra/platform VAs never appear here). */}
                <VaShiftEditor
                  vaUserId={va.userId}
                  vaLabel={va.name ?? va.email}
                />
              </GlassCard>
            );
          })}
        </div>
      )}
    </div>
  );
}
