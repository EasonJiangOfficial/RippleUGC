"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  ClipboardList,
  Building2,
  Users,

  CheckCircle2,
  XCircle,
  Clock,
  Link2,
  Unlink,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { AdminUltraOpsPanel } from "./AdminUltraOpsPanel";
import { AdminVaShiftCard } from "./AdminVaShiftCard";
import { AdminRevisionStatsCard } from "./AdminRevisionStatsCard";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";
import { VA_MAX_CREATORS } from "@/lib/va/session";

interface UltraApplicationRow {
  id: string;
  userId: string;
  status: string;
  notes: string | null;
  appliedAt: string;
  reviewedAt: string | null;
  user: {
    id: string;
    email: string;
    name: string | null;
    plan: string;
    role: string;
    brandId: string | null;
  };
}

interface UltraCreatorRow {
  id: string;
  email: string;
  name: string | null;
  brandId: string | null;
  assignedBrand: { id: string; brandName: string | null; email: string } | null;
}

interface BrandRow {
  id: string;
  email: string;
  brandName: string | null;
}

interface BrandSuggestion {
  brandId: string;
  brandName: string | null;
  email: string;
  score: number;
}

interface VaRow {
  userId: string;
  name: string | null;
  email: string;
  orgName: string | null;
  assignedCount: number;
  maxCreators: number;
}

interface VaAssignmentRow {
  id: string;
  vaUserId: string;
  creatorUserId: string;
}

const STATUS_BADGE: Record<string, string> = {
  PENDING: "bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
  APPROVED: "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
  REJECTED: "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
  WAITLISTED: "bg-[color-mix(in_srgb,var(--link)_15%,transparent)] text-[var(--link)] border-[color-mix(in_srgb,var(--link)_30%,transparent)]",
};

export default function AdminUltraTab() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [applications, setApplications] = useState<UltraApplicationRow[]>([]);
  const [capacityRemaining, setCapacityRemaining] = useState(0);
  const [ultraCreators, setUltraCreators] = useState<UltraCreatorRow[]>([]);
  const [brands, setBrands] = useState<BrandRow[]>([]);
  const [actingId, setActingId] = useState<string | null>(null);

  const [selectedCreatorId, setSelectedCreatorId] = useState("");
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [suggestions, setSuggestions] = useState<BrandSuggestion[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [assigningBrand, setAssigningBrand] = useState(false);

  const [vas, setVas] = useState<VaRow[]>([]);
  const [vaCreators, setVaCreators] = useState<{ id: string; name: string | null; email: string }[]>([]);
  const [assignments, setAssignments] = useState<VaAssignmentRow[]>([]);
  const [selectedVaId, setSelectedVaId] = useState("");
  const [selectedVaCreatorId, setSelectedVaCreatorId] = useState("");
  const [vaLoading, setVaLoading] = useState(false);
  const [vaAssigning, setVaAssigning] = useState(false);
  const [capDraft, setCapDraft] = useState<number | null>(null);
  const [capSaving, setCapSaving] = useState(false);

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/ultra/applications");
      const data = await readAdminApiResponse<{
        applications: UltraApplicationRow[];
        capacityRemaining: number;
        ultraCreators: UltraCreatorRow[];
        brands: BrandRow[];
      }>(res);
      if (!data) return;
      setApplications(data.applications);
      setCapacityRemaining(data.capacityRemaining);
      setUltraCreators(data.ultraCreators);
      setBrands(data.brands);
      if (!selectedCreatorId && data.ultraCreators[0]) {
        setSelectedCreatorId(data.ultraCreators[0].id);
      }
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, [selectedCreatorId]);

  const loadVaData = useCallback(async () => {
    setVaLoading(true);
    try {
      const res = await fetch("/api/admin/ultra/va-assignments");
      const data = await readAdminApiResponse<{
        vas: VaRow[];
        creators: { id: string; name: string | null; email: string }[];
        assignments: VaAssignmentRow[];
      }>(res);
      if (!data) return;
      setVas(data.vas);
      setVaCreators(data.creators);
      setAssignments(data.assignments);
      if (!selectedVaId && data.vas[0]) setSelectedVaId(data.vas[0].userId);
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setVaLoading(false);
    }
  }, [selectedVaId]);

  useEffect(() => {
    void loadApplications();
    void loadVaData();
  }, [loadApplications, loadVaData]);

  useEffect(() => {
    if (!selectedCreatorId) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setSuggestionsLoading(true);
      try {
        const res = await fetch(
          `/api/admin/ultra/brand-suggestions?creatorId=${encodeURIComponent(selectedCreatorId)}`,
        );
        const data = await readAdminApiResponse<{ suggestions: BrandSuggestion[] }>(res);
        if (!cancelled) setSuggestions(data?.suggestions ?? []);
      } catch {
        if (!cancelled) setSuggestions([]);
      } finally {
        if (!cancelled) setSuggestionsLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [selectedCreatorId]);

  const handleApplicationAction = async (
    id: string,
    action: "approve" | "reject" | "waitlist",
  ) => {
    setActingId(id);
    try {
      const res = await fetch(`/api/admin/ultra/applications/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      await readAdminApiResponse(res);
      await loadApplications();
    } catch (err) {
      alert(describeAdminApiError(err));
    } finally {
      setActingId(null);
    }
  };

  const handleAssignBrand = async (brandId: string | null) => {
    if (!selectedCreatorId) return;
    setAssigningBrand(true);
    try {
      const res = await fetch(
        `/api/admin/ultra/creators/${selectedCreatorId}/brand`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brandId }),
        },
      );
      await readAdminApiResponse(res);
      await loadApplications();
    } catch (err) {
      alert(describeAdminApiError(err));
    } finally {
      setAssigningBrand(false);
    }
  };

  const handleVaAssign = async () => {
    if (!selectedVaId || !selectedVaCreatorId) return;
    setVaAssigning(true);
    try {
      const res = await fetch("/api/admin/ultra/va-assignments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vaUserId: selectedVaId,
          creatorUserId: selectedVaCreatorId,
        }),
      });
      await readAdminApiResponse(res);
      setSelectedVaCreatorId("");
      await loadVaData();
      await loadApplications();
    } catch (err) {
      alert(describeAdminApiError(err));
    } finally {
      setVaAssigning(false);
    }
  };

  const handleVaUnassign = async (creatorUserId: string) => {
    setVaAssigning(true);
    try {
      const res = await fetch("/api/admin/ultra/va-assignments", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorUserId }),
      });
      await readAdminApiResponse(res);
      await loadVaData();
    } catch (err) {
      alert(describeAdminApiError(err));
    } finally {
      setVaAssigning(false);
    }
  };

  const selectedVa = vas.find((v) => v.userId === selectedVaId);
  const vaSlotsUsed = selectedVa?.assignedCount ?? 0;
  const vaCap = selectedVa?.maxCreators ?? VA_MAX_CREATORS;

  // Keep the cap editor in sync with the selected VA's current cap.
  useEffect(() => {
    setCapDraft(selectedVa ? selectedVa.maxCreators : null);
  }, [selectedVa]);

  const handleSaveMaxCreators = async () => {
    if (!selectedVaId || capDraft == null || capDraft === selectedVa?.maxCreators) {
      return;
    }
    setCapSaving(true);
    try {
      const res = await fetch("/api/admin/ultra/va-profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vaUserId: selectedVaId, maxCreators: capDraft }),
      });
      await readAdminApiResponse(res);
      await loadVaData();
      await loadApplications();
    } catch (err) {
      alert(describeAdminApiError(err));
      // Revert the draft to the persisted value on failure.
      setCapDraft(selectedVa ? selectedVa.maxCreators : null);
    } finally {
      setCapSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-themed-muted">
        <RippleLoader variant="inline" label="Loading Ultra management" />
      </div>
    );
  }

  return (
    <motion.div
      key="ultra-managed"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {error && (
        <p role="alert" className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {/* Today's operations — the daily surface, so it leads the tab */}
      <AdminUltraOpsPanel />

      {/* Applications queue */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4">
        <AdminSectionHeader
          eyebrow="Ultra managed"
          title={<><em>Application</em> queue</>}
          description="Review creator applications. Capacity is the sum of open VA slots (3 per VA minus current assignments)."
          icon={ClipboardList}
          accent="amber"
          meta={
            <Badge variant="default" className="tabular-nums">
              {capacityRemaining} slot{capacityRemaining !== 1 ? "s" : ""} available
            </Badge>
          }
        />

        {applications.length === 0 ? (
          <p className="text-sm text-themed-muted">No applications yet.</p>
        ) : (
          <div className="space-y-2">
            {applications.map((app) => (
              <div
                key={app.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-themed p-3"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-themed">
                      {app.user.name || app.user.email}
                    </span>
                    <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[app.status] ?? STATUS_BADGE.PENDING}`}>
                      {app.status}
                    </span>
                  </div>
                  <p className="text-xs text-themed-dim">{app.user.email}</p>
                  <p className="text-xs text-themed-dim">
                    Applied {new Date(app.appliedAt).toLocaleDateString()}
                  </p>
                </div>
                {/* PENDING and WAITLISTED are both pre-decision: approve/
                    reject stay available for waitlisted apps (the API claims
                    from either status). Waitlist itself only applies to
                    PENDING — the API 409s a waitlist-of-waitlisted. */}
                {(app.status === "PENDING" || app.status === "WAITLISTED") && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={actingId === app.id}
                      onClick={() => void handleApplicationAction(app.id, "approve")}
                      className="inline-flex items-center gap-1 rounded-lg bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--color-success)] hover:bg-[var(--color-success)]/25 disabled:opacity-50"
                    >
                      {actingId === app.id ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      Approve
                    </button>
                    {app.status === "PENDING" && (
                      <button
                        type="button"
                        disabled={actingId === app.id}
                        onClick={() => void handleApplicationAction(app.id, "waitlist")}
                        className="inline-flex items-center gap-1 rounded-lg bg-[color-mix(in_srgb,var(--link)_15%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--link)] hover:bg-[color-mix(in_srgb,var(--link)_25%,transparent)] disabled:opacity-50"
                      >
                        <Clock className="h-3.5 w-3.5" />
                        Waitlist
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={actingId === app.id}
                      onClick={() => void handleApplicationAction(app.id, "reject")}
                      className="inline-flex items-center gap-1 rounded-lg bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--color-danger)] hover:bg-[var(--danger-fill)]/25 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Brand assignment */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4">
        <AdminSectionHeader
          eyebrow="Ultra managed"
          title={<>Assign <em>brand</em></>}
          description="Group an Ultra creator under a brand org. Suggestions are ranked by campaign-name overlap — confirm manually."
          icon={Building2}
          accent="blue"
        />

        <div className="grid gap-4 md:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">Ultra creator</span>
            <Select value={selectedCreatorId || "__empty__"} onValueChange={(v) => {
                setSelectedCreatorId(v);
                setSelectedBrandId("");
              }}>
              <SelectTrigger className="glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value="__empty__">Select creator…</SelectItem>
              {ultraCreators.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name || c.email}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-themed-muted">Brand org</span>
            <Select value={selectedBrandId || "__empty__"} onValueChange={(v) => setSelectedBrandId(v)}>
              <SelectTrigger className="glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>

              <SelectItem value="__empty__">Select brand…</SelectItem>
              {brands.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.brandName || b.email}
                </SelectItem>
              ))}
                          </SelectContent>
            </Select>
          </label>
        </div>

        {suggestionsLoading ? (
          <p className="text-xs text-themed-muted">Loading suggestions…</p>
        ) : suggestions.length > 0 ? (
          <div className="surface-secondary flex flex-wrap gap-2 rounded-xl border border-themed p-3">
            <span className="w-full text-xs font-medium text-themed-muted">Suggested matches</span>
            {suggestions.slice(0, 6).map((s) => (
              <button
                key={s.brandId}
                type="button"
                onClick={() => setSelectedBrandId(s.brandId)}
                className="rounded-full border border-themed bg-[var(--surface)] px-3 py-1 text-xs text-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03]"
              >
                {s.brandName || s.email}
                <span className="ml-1 text-themed-dim tabular-nums">
                  {Math.round(s.score * 100)}%
                </span>
              </button>
            ))}
          </div>
        ) : selectedCreatorId ? (
          <p className="text-xs text-themed-muted">No strong name matches — pick a brand manually.</p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={!selectedCreatorId || !selectedBrandId || assigningBrand}
            onClick={() => void handleAssignBrand(selectedBrandId)}
            className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            {assigningBrand ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> : <Link2 className="h-4 w-4" />}
            Assign brand
          </button>
          <button
            type="button"
            disabled={!selectedCreatorId || assigningBrand}
            onClick={() => void handleAssignBrand(null)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-themed px-4 py-2 text-sm font-medium text-themed-muted hover:text-themed disabled:opacity-50"
          >
            <Unlink className="h-4 w-4" />
            Clear brand
          </button>
        </div>
      </div>

      {/* In-house staff creation moved to the admin Manage tab (staff are minted
          org-free under the Ripple platform org, then assigned to campaigns/
          brands or to Ultra creators). See AdminManageTab. */}

      {/* VA assignments */}
      <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4">
        <AdminSectionHeader
          eyebrow="Ultra managed"
          title={<>VA <em>assignments</em></>}
          description="Pair a VA staff seat with Ultra creators. Each VA manages at most three creators."
          icon={Users}
          accent="emerald"
          meta={
            selectedVa ? (
              <Badge variant="default" className="tabular-nums">
                {vaSlotsUsed} of {vaCap} slots
              </Badge>
            ) : null
          }
        />

        {vaLoading ? (
          <p className="text-sm text-themed-muted">Loading VA roster…</p>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-themed-muted">VA</span>
                <Select value={selectedVaId || "__empty__"} onValueChange={(v) => setSelectedVaId(v)}>
                  <SelectTrigger className="glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>

                  <SelectItem value="__empty__">Select VA…</SelectItem>
                  {vas.map((v) => (
                    <SelectItem key={v.userId} value={v.userId}>
                      {v.name || v.email} ({v.assignedCount}/{v.maxCreators})
                    </SelectItem>
                  ))}
                                  </SelectContent>
                </Select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-themed-muted">Ultra creator</span>
                <Select value={selectedVaCreatorId || "__empty__"} onValueChange={(v) => setSelectedVaCreatorId(v)}>
                  <SelectTrigger className="glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>

                  <SelectItem value="__empty__">Select creator…</SelectItem>
                  {vaCreators.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name || c.email}
                    </SelectItem>
                  ))}
                                  </SelectContent>
                </Select>
              </label>
            </div>

            <button
              type="button"
              disabled={
                !selectedVaId ||
                !selectedVaCreatorId ||
                vaAssigning ||
                vaSlotsUsed >= vaCap
              }
              onClick={() => void handleVaAssign()}
              className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
            >
              {vaAssigning ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> : <Link2 className="h-4 w-4" />}
              Assign to VA
            </button>

            {/* Per-VA creator cap editor (admin-configurable, default 3). */}
            {selectedVa && (
              <div className="flex flex-wrap items-end gap-3 border-t border-themed pt-4">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-themed-muted">
                    Creator cap for {selectedVa.name || selectedVa.email}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    step={1}
                    value={capDraft ?? ""}
                    onChange={(e) => {
                      const n = Number.parseInt(e.target.value, 10);
                      setCapDraft(Number.isNaN(n) ? null : n);
                    }}
                    className="glass-input h-10 w-24 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed tabular-nums"
                    aria-label="Creator cap"
                  />
                </label>
                <button
                  type="button"
                  disabled={
                    capSaving ||
                    capDraft == null ||
                    capDraft < 1 ||
                    capDraft > 10 ||
                    capDraft === selectedVa.maxCreators
                  }
                  onClick={() => void handleSaveMaxCreators()}
                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-themed px-4 text-sm font-medium text-themed-muted hover:text-themed disabled:opacity-50"
                >
                  {capSaving ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> : null}
                  Save cap
                </button>
                <p className="w-full text-xs text-themed-dim">
                  Between 1 and 10. Lowering below the {vaSlotsUsed} creators this
                  VA already manages is rejected — reassign first.
                </p>
              </div>
            )}

            {assignments.length > 0 && (
              <div className="space-y-2 border-t border-themed pt-4">
                <p className="text-xs font-medium text-themed-muted">Current assignments</p>
                {assignments.map((a) => {
                  const va = vas.find((v) => v.userId === a.vaUserId);
                  const creator = vaCreators.find((c) => c.id === a.creatorUserId);
                  return (
                    <div
                      key={a.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-themed p-2 text-sm"
                    >
                      <span className="text-themed">
                        {(va?.name || va?.email || a.vaUserId) + " → " + (creator?.name || creator?.email || a.creatorUserId)}
                      </span>
                      <button
                        type="button"
                        disabled={vaAssigning}
                        onClick={() => void handleVaUnassign(a.creatorUserId)}
                        className="text-xs text-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50"
                      >
                        Unassign
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* Per-VA shift + capacity editor (appears when a VA is selected above). */}
      {selectedVaId && (
        <AdminVaShiftCard
          key={selectedVaId}
          vaUserId={selectedVaId}
          vaLabel={selectedVa?.name || selectedVa?.email || "this VA"}
        />
      )}

      {/* Revision iterations rollup (owner directive 2026-07-10) — self-contained,
          fetches its own data, no state threaded from this tab. */}
      <AdminRevisionStatsCard />
    </motion.div>
  );
}
