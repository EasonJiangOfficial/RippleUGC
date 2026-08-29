"use client";

/**
 * AdminEditEscalationQueue — the owner's dispute inbox.
 *
 * An editor flags a revision as unreasonable. This is where the owner
 * decides: keep the editor on the job, or send the job back to the pool
 * (the editor loses the pay minted at claim).
 */
import { useCallback, useEffect, useState } from "react";
import { Flag } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { issueReasonLabel, EDIT_REQUEST_ISSUE_KIND } from "@/lib/editor/issue-reasons";
import type { AdminEditEscalationDto } from "@/lib/editor/admin-queue";
import { AdminSegmented } from "./AdminPrimitives";

type OpenFilter = "open" | "all";

function personLabel(person: { name: string | null; email: string } | null): string {
  if (!person) return "";
  return person.name || person.email;
}

function formatWhen(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString();
}

export default function AdminEditEscalationQueue() {
  const [filter, setFilter] = useState<OpenFilter>("open");
  const [rows, setRows] = useState<AdminEditEscalationDto[] | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = filter === "open" ? "?open=1" : "?open=0";
      const res = await fetch(`/api/admin/edit-request-escalations${qs}`);
      if (!res.ok) {
        setError("Could not load escalations.");
        return;
      }
      const data = (await res.json()) as {
        escalations?: AdminEditEscalationDto[];
        openCount?: number;
      };
      setRows(data.escalations ?? []);
      setOpenCount(typeof data.openCount === "number" ? data.openCount : 0);
    } catch {
      setError("Could not load escalations.");
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  function showBanner(message: string) {
    setBanner(message);
    window.setTimeout(() => setBanner(null), 6000);
  }

  async function decide(row: AdminEditEscalationDto, decision: "keep" | "repool") {
    if (busyId) return;
    if (
      decision === "repool" &&
      !confirm(
        "Send this job back to the pool? The current editor loses the pay from this claim.",
      )
    ) {
      return;
    }
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/admin/edit-request-escalations/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        showBanner(`Error: ${data.error ?? "Could not decide this escalation"}`);
        return;
      }
      showBanner(
        decision === "keep"
          ? "Kept with the editor. The flag is closed."
          : "Job sent back to the pool. The editor lost the pay on this claim.",
      );
      await load();
    } catch {
      showBanner("Network error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-themed">
            <Flag className="h-5 w-5 text-[var(--color-primary)]" aria-hidden />
            Escalations
            {openCount > 0 && (
              <span
                data-testid="admin-edit-escalations-open-count"
                className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_18%,transparent)] px-2 py-0.5 text-xs font-semibold text-[var(--color-warning)]"
              >
                {openCount} open
              </span>
            )}
          </h2>
          <p className="mt-1 text-sm text-themed-muted">
            An editor flagged a revision as unreasonable. Keep them on the job,
            or send it back to the pool (they lose the pay from this claim).
          </p>
        </div>
        <AdminSegmented
          options={[
            { value: "open", label: "Open" },
            { value: "all", label: "All" },
          ]}
          value={filter}
          onChange={setFilter}
          ariaLabel="Filter escalations"
          size="sm"
        />
      </div>

      {banner && (
        <div
          role="alert"
          className={`rounded-xl px-4 py-3 text-sm font-medium ${
            banner.startsWith("Error")
              ? "bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)]"
              : "bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]"
          }`}
        >
          {banner}
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {rows === null ? (
        <div className="flex justify-center py-10">
          <RippleLoader variant="inline" label="Loading escalations" size={20} />
        </div>
      ) : rows.length === 0 ? (
        <p
          data-testid="admin-edit-escalations-empty"
          className="py-6 text-center text-sm text-themed-muted"
        >
          {/* ⚠️ THIS EMPTY STATE PROMISES NOTHING, AND THAT IS DELIBERATE.
              It has now been wrong twice. First it said "Editors flag a
              revision from their job board", naming the ghost "Flag request"
              button deleted 2026-08-27 (owner: "remove the flag request button
              I dont even know what that is"). Then it was rewritten to describe
              the one remaining producer — an editor hands a job back, the
              release refuses, and the dialog turns into the flag — which is
              also not true TODAY: that refusal is `ALREADY_PAID_OUT`, and
              `lib/editor/requests.ts` can only return it for an accrual that
              has physically been paid, which `EDITOR_PAYOUT_ENABLED` makes
              impossible. So no editor action can currently add a row here.

              The queue still renders (rows written before the button was
              deleted are real, and the producer comes back the week payouts are
              switched on), but the copy no longer teaches an admin a mechanism
              they cannot trigger. If editors are ever given a flag control
              again, describe THAT — not this comment. */}
          {filter === "open"
            ? "No open escalations."
            : "No escalations yet."}
        </p>
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => {
            const busy = busyId === row.id;
            const reason = issueReasonLabel(
              EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION,
              row.reasonCode,
            );
            return (
              <li
                key={row.id}
                data-testid={`admin-edit-escalation-${row.id}`}
                className="rounded-xl border border-themed p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-themed">
                      {row.job.title || row.job.caption || "Untitled edit"}
                    </p>
                    <p className="mt-0.5 text-xs text-themed-dim">
                      {personLabel(row.actor)} flagged {formatWhen(row.createdAt)}
                      {row.open ? "" : " · closed"}
                    </p>
                  </div>
                  {row.open && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(row, "keep")}
                        data-testid={`admin-edit-escalation-keep-${row.id}`}
                        className="inline-flex h-9 items-center rounded-lg border border-themed px-3 text-xs font-medium text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {busy ? (
                          <RippleLoader
                            variant="inline"
                            hideLabel
                            color="current"
                            label="Saving"
                            size={14}
                          />
                        ) : (
                          "Keep with editor"
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(row, "repool")}
                        data-testid={`admin-edit-escalation-repool-${row.id}`}
                        className="inline-flex h-9 items-center rounded-lg glass-button-primary px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Send back to pool
                      </button>
                    </div>
                  )}
                </div>

                <dl className="mt-3 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-xs text-themed-dim">Creator</dt>
                    <dd className="text-themed-muted">{personLabel(row.job.creator)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-themed-dim">Editor</dt>
                    <dd className="text-themed-muted">{personLabel(row.job.editor)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-themed-dim">Job status</dt>
                    <dd className="text-themed-muted">{row.job.status}</dd>
                  </div>
                </dl>

                <p className="mt-3 text-sm text-themed">
                  <span className="text-micro font-medium uppercase text-themed-dim">
                    Why{" "}
                  </span>
                  {reason}
                </p>
                {row.reasonNote && (
                  <p className="mt-1 text-sm text-themed-muted">{row.reasonNote}</p>
                )}
                {row.job.latestRevision && (
                  <p className="mt-2 text-sm text-themed-muted">
                    <span className="text-micro font-medium uppercase text-themed-dim">
                      Latest revision{" "}
                    </span>
                    Round {row.job.latestRevision.revisionNumber}:{" "}
                    {row.job.latestRevision.note}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
