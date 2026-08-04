"use client";

/**
 * Leader-facing VA management: invite VA staff and assign org creators to them.
 *
 * Shared by the brand (/brand/team/va) and community (/community/team/va)
 * leader pages — only the invite endpoint differs (VA invites route through the
 * org's own team-invite API, which auto-provisions the coaching account). The
 * VA↔creator assignment API (/api/brand/team/va-assignments) is org-scoped
 * server-side via requireBrandOwner and serves BOTH org kinds.
 *
 * MONEY-FREE: shows only names/emails — never pay/payout.
 */
import { useCallback, useEffect, useState } from "react";
import { Plus, X, UserPlus, Users } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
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

const ASSIGN_ENDPOINT = "/api/brand/team/va-assignments";

export function VaManager({
  inviteEndpoint,
  // When true (e.g. folded onto the unified team page, which already renders
  // its own invite card), hide ONLY this component's internal invite form —
  // the VA roster + creator assignment UI stays intact. Defaults to false so
  // standalone callers are unchanged.
  hideInvite = false,
}: {
  inviteEndpoint: string;
  hideInvite?: boolean;
}) {
  const [data, setData] = useState<VaData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(ASSIGN_ENDPOINT);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      setData(await res.json());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, []);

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
      const res = await fetch(ASSIGN_ENDPOINT, {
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
      const res = await fetch(ASSIGN_ENDPOINT, {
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
      <PageHeader
        icon={Users}
        title="Virtual assistants"
        description="Invite a VA and assign the creators whose posting & warmup schedules they manage. A VA only ever sees their assigned creators — never money."
      />

      {error && (
        <div
          role="alert"
          className="border border-[var(--color-danger)] bg-[var(--color-danger)]/10 px-4 py-2 text-body-sm text-[var(--color-danger)]"
        >
          {error}
        </div>
      )}

      {/* Invite — hidden when folded onto the unified team page. */}
      {!hideInvite && (
        <div className="surface-card space-y-3 p-5">
          <h2 className="flex items-center gap-1.5 text-heading-3 text-themed">
            <UserPlus className="h-4 w-4" /> Invite a VA
          </h2>
          <form onSubmit={inviteVa} className="flex flex-col gap-2 sm:flex-row">
            <input
              type="email"
              required
              placeholder="va@email.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              className="glass-input h-9 flex-1 px-3 text-body-sm"
            />
            <input
              type="text"
              placeholder="Name (optional)"
              value={inviteName}
              onChange={(e) => setInviteName(e.target.value)}
              className="glass-input h-9 px-3 text-body-sm sm:w-48"
            />
            <button
              type="submit"
              disabled={busy}
              className="glass-button-primary inline-flex h-9 items-center justify-center px-4 text-body-sm font-medium"
            >
              Invite
            </button>
          </form>
        </div>
      )}

      {/* VA roster + assignments */}
      {(data?.vas ?? []).length === 0 ? (
        <EmptyState
          icon={Users}
          title="No VAs yet"
          description="Invite one above to get started."
        />
      ) : (
        <div className="space-y-4">
          {data!.vas.map((va) => {
            const myCreatorIds = data!.assignments
              .filter((a) => a.vaUserId === va.userId)
              .map((a) => a.creatorUserId);
            const atCap = myCreatorIds.length >= data!.maxPerVa;
            return (
              <div key={va.userId} className="surface-card space-y-3 p-5">
                <div className="flex items-center gap-3">
                  <Avatar name={va.name} fallback={va.email} src={va.image} size={36} />
                  <div className="min-w-0">
                    <p className="truncate text-body-sm font-medium text-themed">
                      {va.name ?? va.email}
                    </p>
                    <p className="truncate font-mono text-mono-data text-themed-muted">
                      {va.email}
                    </p>
                  </div>
                  <span className="ml-auto shrink-0 font-mono text-micro uppercase tabular-nums text-themed-muted">
                    {myCreatorIds.length}/{data!.maxPerVa} creators
                  </span>
                </div>

                {/* Assigned creators */}
                <div className="flex flex-wrap gap-2">
                  {myCreatorIds.length === 0 ? (
                    <span className="text-body-sm text-themed-muted">
                      No creators assigned.
                    </span>
                  ) : (
                    myCreatorIds.map((cid) => {
                      const c = creatorById.get(cid);
                      return (
                        <span
                          key={cid}
                          className="flex items-center gap-1.5 rounded-sm border border-current px-2 py-0.5 text-body-sm text-themed-muted"
                        >
                          {c?.name ?? c?.email ?? cid}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => unassign(cid)}
                            className="text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)] disabled:opacity-50"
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
                    <Plus className="h-3.5 w-3.5 text-themed-muted" />
                    <select
                      disabled={busy}
                      defaultValue=""
                      onChange={(e) => {
                        const v = e.target.value;
                        e.target.value = "";
                        if (v) void assign(va.userId, v);
                      }}
                      className="glass-input h-9 px-2 text-body-sm"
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
                  <p className="text-body-sm text-themed-muted">
                    At the {data!.maxPerVa}-creator limit.
                  </p>
                )}

                {/* Per-VA shift editor — brand managers set their own VAs'
                    working hours (Ultra/platform VAs never appear here). */}
                <VaShiftEditor
                  vaUserId={va.userId}
                  vaLabel={va.name ?? va.email}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
