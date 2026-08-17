"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Users, Link2, Unlink } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { AdminSectionHeader } from "./AdminSectionHeader";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

/**
 * AdminStaffAssignmentsCard — per-staff-member assignment management on the
 * admin Manage tab (Task #27). Assign an in-house VA or editor to ULTRA
 * creators (the "assign to the Ultra tier" half of the owner directive), reusing
 * the existing admin APIs:
 *   - VA → creator:     /api/admin/ultra/va-assignments   (1:1; creatorUserId @unique)
 *   - editor → creator: /api/admin/ultra/editor-assignments (many↔many)
 *
 * Server 409s (VA over-capacity, cross-org creator) and 404s surface as READABLE
 * inline messages via describeAdminApiError — never a raw-JSON toast (B3). The
 * creator pool is ULTRA-only (both APIs filter on ULTRA_MANAGED_PLAN server-side).
 *
 * NOTE (owner/orchestrator decision pending): brand-CAMPAIGN assignment for
 * normal brand staff is intentionally NOT here — a platform-seated staffer can't
 * hold a second confined (VA/editor) seat on a brand org (lib/team/seat-conflict.ts),
 * so "brand-assign an in-house staffer" needs a product decision (re-seat vs new
 * model). This card ships only the unambiguous Ultra-creator half.
 */

interface StaffRow {
  userId: string;
  email: string;
  name: string | null;
  role: string;
  hasVaProfile: boolean;
}

interface CreatorRow {
  id: string;
  name: string | null;
  email: string;
}

interface VaRow {
  userId: string;
  name: string | null;
  email: string;
  assignedCount: number;
  maxCreators: number;
}

interface VaAssignmentRow {
  id: string;
  vaUserId: string;
  creatorUserId: string;
}

interface EditorAssignmentRow {
  id: string;
  editorUserId: string;
  creatorUserId: string;
}

const ROLE_LABELS: Record<string, string> = {
  EDITOR: "Editor",
  HEAD_EDITOR: "Head editor",
  VA: "VA",
};

const EDITOR_ROLES = new Set(["EDITOR", "HEAD_EDITOR"]);

const selectCls =
  "glass-input h-10 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed";

export function AdminStaffAssignmentsCard() {
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [vas, setVas] = useState<VaRow[]>([]);
  const [vaCreators, setVaCreators] = useState<CreatorRow[]>([]);
  const [vaAssignments, setVaAssignments] = useState<VaAssignmentRow[]>([]);
  const [editorCreators, setEditorCreators] = useState<CreatorRow[]>([]);
  const [editorAssignments, setEditorAssignments] = useState<
    EditorAssignmentRow[]
  >([]);

  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [selectedCreatorId, setSelectedCreatorId] = useState("");

  const [loading, setLoading] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [staffRes, vaRes, editorRes] = await Promise.all([
        fetch("/api/admin/ultra/staff"),
        fetch("/api/admin/ultra/va-assignments"),
        fetch("/api/admin/ultra/editor-assignments"),
      ]);
      const staffData = await readAdminApiResponse<{ staff: StaffRow[] }>(
        staffRes,
      );
      const vaData = await readAdminApiResponse<{
        vas: VaRow[];
        creators: CreatorRow[];
        assignments: VaAssignmentRow[];
      }>(vaRes);
      const editorData = await readAdminApiResponse<{
        creators: CreatorRow[];
        assignments: EditorAssignmentRow[];
      }>(editorRes);

      setStaff(staffData?.staff ?? []);
      setVas(vaData?.vas ?? []);
      setVaCreators(vaData?.creators ?? []);
      setVaAssignments(vaData?.assignments ?? []);
      setEditorCreators(editorData?.creators ?? []);
      setEditorAssignments(editorData?.assignments ?? []);
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const selectedStaff = useMemo(
    () => staff.find((s) => s.userId === selectedStaffId) ?? null,
    [staff, selectedStaffId],
  );
  const isVa = selectedStaff?.role === "VA";
  const isEditor = selectedStaff ? EDITOR_ROLES.has(selectedStaff.role) : false;

  // The selected staffer's current creator assignments + the assignable pool.
  const vaRow = useMemo(
    () => vas.find((v) => v.userId === selectedStaffId) ?? null,
    [vas, selectedStaffId],
  );
  const vaSlotsUsed = vaRow?.assignedCount ?? 0;
  const vaCap = vaRow?.maxCreators ?? 3;
  const vaAtCapacity = isVa && vaSlotsUsed >= vaCap;

  const creatorPool = isVa ? vaCreators : editorCreators;
  const creatorLabel = useCallback(
    (creatorUserId: string) => {
      const c = creatorPool.find((x) => x.id === creatorUserId);
      return c?.name || c?.email || creatorUserId;
    },
    [creatorPool],
  );

  const currentAssignments = useMemo(() => {
    if (isVa) {
      return vaAssignments
        .filter((a) => a.vaUserId === selectedStaffId)
        .map((a) => a.creatorUserId);
    }
    if (isEditor) {
      return editorAssignments
        .filter((a) => a.editorUserId === selectedStaffId)
        .map((a) => a.creatorUserId);
    }
    return [];
  }, [isVa, isEditor, vaAssignments, editorAssignments, selectedStaffId]);

  const handleSelectStaff = (userId: string) => {
    setSelectedStaffId(userId);
    setSelectedCreatorId("");
    setError(null);
    setOk(null);
  };

  const handleAssign = async () => {
    if (!selectedStaffId || !selectedCreatorId || !selectedStaff) return;
    setAssigning(true);
    setError(null);
    setOk(null);
    try {
      const res = isVa
        ? await fetch("/api/admin/ultra/va-assignments", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              vaUserId: selectedStaffId,
              creatorUserId: selectedCreatorId,
            }),
          })
        : await fetch("/api/admin/ultra/editor-assignments", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              editorUserId: selectedStaffId,
              creatorUserId: selectedCreatorId,
            }),
          });
      await readAdminApiResponse(res);
      setOk(
        `Assigned ${creatorLabel(selectedCreatorId)} to ${
          selectedStaff.name || selectedStaff.email
        }.`,
      );
      setSelectedCreatorId("");
      await loadAll();
    } catch (err) {
      // (B3) Readable inline message — the server's { error } text (VA cap 409,
      // cross-org 409, non-ULTRA 404), NOT a raw-JSON toast.
      setError(describeAdminApiError(err));
    } finally {
      setAssigning(false);
    }
  };

  const handleUnassign = async (creatorUserId: string) => {
    if (!selectedStaff) return;
    setAssigning(true);
    setError(null);
    setOk(null);
    try {
      const res = isVa
        ? await fetch("/api/admin/ultra/va-assignments", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ creatorUserId }),
          })
        : await fetch("/api/admin/ultra/editor-assignments", {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              editorUserId: selectedStaffId,
              creatorUserId,
            }),
          });
      await readAdminApiResponse(res);
      await loadAll();
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setAssigning(false);
    }
  };

  const assignable = isVa || isEditor;

  return (
    <Card className="p-5 space-y-4">
      <AdminSectionHeader
        eyebrow="Ultra managed"
        title={
          <>
            Staff <em>assignments</em>
          </>
        }
        description="Assign an in-house VA or editor to the Ultra creators they manage. VAs manage a capped roster; editors can share many creators."
        icon={Users}
        accent="emerald"
      />

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]"
        >
          {error}
        </p>
      )}
      {ok && (
        <p className="rounded-lg border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] px-3 py-2 text-sm text-[var(--color-success)]">
          {ok}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-themed-muted">Loading staff…</p>
      ) : staff.length === 0 ? (
        <p className="text-xs text-themed-dim">
          No editor or VA seats yet — create staff above first.
        </p>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-themed-muted">
                Staff member
              </span>
              <Select value={selectedStaffId || "__empty__"} onValueChange={(v) => handleSelectStaff(v)}>
                <SelectTrigger className={selectCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="__empty__">Select staff…</SelectItem>
                {staff.map((s) => (
                  <SelectItem key={s.userId} value={s.userId}>
                    {(s.name || s.email) +
                      " · " +
                      (ROLE_LABELS[s.role] ?? s.role)}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-medium text-themed-muted">
                Ultra creator
              </span>
              <Select value={selectedCreatorId || "__empty__"} onValueChange={(v) => setSelectedCreatorId(v)} disabled={!assignable}>
                <SelectTrigger className={selectCls}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                <SelectItem value="__empty__">Select creator…</SelectItem>
                {creatorPool.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name || c.email}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </label>
          </div>

          {selectedStaff && !assignable && (
            <p className="text-xs text-themed-dim">
              {ROLE_LABELS[selectedStaff.role] ?? selectedStaff.role} seats are
              not assigned to individual creators.
            </p>
          )}

          {isVa && (
            <p className="text-xs text-themed-muted tabular-nums">
              {vaSlotsUsed} of {vaCap} VA slots used
              {vaAtCapacity ? " — at capacity, unassign a creator first." : ""}
            </p>
          )}

          <button
            type="button"
            disabled={
              !selectedStaffId ||
              !selectedCreatorId ||
              !assignable ||
              assigning ||
              vaAtCapacity
            }
            onClick={() => void handleAssign()}
            className="glass-button-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            {assigning ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
            ) : (
              <Link2 className="h-4 w-4" />
            )}
            Assign to creator
          </button>

          {selectedStaff && assignable && (
            <div className="space-y-2 border-t border-themed pt-4">
              <p className="text-xs font-medium text-themed-muted">
                Current creators for {selectedStaff.name || selectedStaff.email}
              </p>
              {currentAssignments.length === 0 ? (
                <p className="text-xs text-themed-dim">No creators assigned.</p>
              ) : (
                currentAssignments.map((creatorUserId) => (
                  <div
                    key={creatorUserId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-themed p-2 text-sm"
                  >
                    <span className="min-w-0 text-themed">
                      {creatorLabel(creatorUserId)}
                    </span>
                    <button
                      type="button"
                      disabled={assigning}
                      onClick={() => void handleUnassign(creatorUserId)}
                      className="inline-flex items-center gap-1 text-xs text-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50"
                    >
                      <Unlink className="h-3.5 w-3.5" />
                      Unassign
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
