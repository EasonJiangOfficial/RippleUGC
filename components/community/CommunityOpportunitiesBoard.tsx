"use client";

/**
 * Community LEADER Opportunities board (/community/opportunities). Self-fetching,
 * no props. Four status sub-tabs (Open / Pending referrals / Closed / Rejected),
 * each backed by GET /api/community/opportunities?status=… — the response's
 * `counts` drives the tab labels regardless of which tab is active. Leaders can
 * create/edit posts, close/reopen/delete them, moderate member-submitted
 * referrals (approve/reject/re-approve), and accept/decline applicants.
 *
 * A 404 from the list endpoint means the feature is turned off for this
 * community → a friendly empty state (not an error).
 */
import { useCallback, useEffect, useState } from "react";
import {
  Handshake,
  Plus,
  Pencil,
  Trash2,
  EyeOff,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronRight,
  X,
  ExternalLink,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { toDateInputValue } from "@/lib/date-only";
import { OpportunityFormModal } from "./OpportunityFormModal";
import { OpportunityApplicationsPanel } from "./OpportunityApplicationsPanel";
import {
  buildOpportunityBody,
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  fmtDeadline,
  isHttpUrl,
  leaderSlotsLabel,
  type LeaderCounts,
  type LeaderListResponse,
  type LeaderOpp,
  type OpportunityFormValues,
  type OpportunityStatus,
} from "./opportunities-shared";

const TABS: { id: OpportunityStatus; label: string; countKey: keyof LeaderCounts }[] = [
  { id: "OPEN", label: "Open", countKey: "open" },
  { id: "PENDING", label: "Pending referrals", countKey: "pending" },
  { id: "CLOSED", label: "Closed", countKey: "closed" },
  { id: "REJECTED", label: "Rejected", countKey: "rejected" },
];

const EMPTY_COUNTS: LeaderCounts = { open: 0, pending: 0, closed: 0, rejected: 0 };

function KindBadge({ kind }: { kind: LeaderOpp["kind"] }) {
  return <Badge variant="glass">{kind === "REFERRAL" ? "Referral" : "Opportunity"}</Badge>;
}

function NicheChips({ niches }: { niches: string[] }) {
  if (niches.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {niches.map((n) => (
        <span
          key={n}
          className="rounded-full bg-themed-hover px-2 py-0.5 text-xs text-themed-muted"
        >
          {n}
        </span>
      ))}
    </div>
  );
}

function MetaLine({ opp }: { opp: LeaderOpp }) {
  const bits: string[] = [];
  if (opp.videoType) bits.push(opp.videoType);
  const deadline = fmtDeadline(opp.deadline);
  if (deadline) bits.push(`Due ${deadline}`);
  const slots = leaderSlotsLabel(opp.slots, opp.applicationCount);
  if (slots) bits.push(slots);
  if (bits.length === 0) return null;
  return <p className="mt-2 text-xs text-themed-dim">{bits.join(" · ")}</p>;
}

/**
 * The COLLAPSED leader row summary: name + a two-line description clamp +
 * compensation, with everything else behind a "Details" disclosure.
 *
 * Same complaint, same fix as the member card (owner: "opportunities formatting
 * looks super ugly ngl"). The leader board showed the FULL pre-wrapped
 * description, the niche chips, the meta line and the bonuses line inline on
 * every row of a vertical list, so a handful of posts with long briefs pushed
 * the moderation actions pages apart.
 *
 * IDIOM: an in-row chevron disclosure with `aria-expanded`, NOT a modal —
 * matching OpportunityApplicationsPanel, the drawer that already sits directly
 * below this summary in the same row. A leader moderates in place (approve /
 * reject / close / edit / applicants), so their detail must not steal focus into
 * an overlay the way the member's browse detail does.
 */
export function LeaderOpportunitySummary({ opp }: { opp: LeaderOpp }) {
  const [open, setOpen] = useState(false);
  const compensation = fmtCompensation(opp.payRange);
  const hasMore =
    Boolean(opp.description) ||
    (opp.niches ?? []).length > 0 ||
    Boolean(opp.videoType) ||
    Boolean(opp.deadline) ||
    opp.slots != null ||
    Boolean(opp.bonuses) ||
    isHttpUrl(opp.externalLink) ||
    opp.postedByUserId === null;

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="break-words text-sm font-semibold text-themed">{opp.title}</h3>
        <KindBadge kind={opp.kind} />
        {opp.effectiveStatus === "EXPIRED" && <Badge variant="warning">Expired</Badge>}
      </div>

      {opp.description && !open && (
        <p className="mt-1 line-clamp-2 break-words text-sm text-themed-muted">
          {opp.description}
        </p>
      )}

      <p
        className={`mt-2 text-sm font-medium ${
          compensation ? "text-themed" : "text-themed-dim"
        }`}
      >
        {compensation ?? COMPENSATION_UNSPECIFIED}
      </p>

      {hasMore && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-themed-muted transition hover:text-themed"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          Details
        </button>
      )}

      {open && (
        <div className="mt-2">
          {opp.description && (
            <p className="whitespace-pre-wrap break-words text-sm text-themed-muted">
              {opp.description}
            </p>
          )}
          <NicheChips niches={opp.niches ?? []} />
          <MetaLine opp={opp} />
          {opp.bonuses && (
            <p className="mt-1 text-xs text-themed-dim">Bonuses: {opp.bonuses}</p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {isHttpUrl(opp.externalLink) && (
              <a
                href={opp.externalLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:underline"
              >
                View brief <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {opp.postedByUserId === null && (
              <span className="text-xs text-themed-dim">Posted by a former member</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function CommunityOpportunitiesBoard() {
  const toast = useToast();
  const [tab, setTab] = useState<OpportunityStatus>("OPEN");
  const [opps, setOpps] = useState<LeaderOpp[]>([]);
  const [counts, setCounts] = useState<LeaderCounts>(EMPTY_COUNTS);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<LeaderOpp | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<LeaderOpp | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(
    async (status: OpportunityStatus, cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError(false);
      try {
        const params = new URLSearchParams({ status, sort: "newest" });
        if (cursor) params.set("cursor", cursor);
        const res = await fetch(`/api/community/opportunities?${params.toString()}`);
        if (res.status === 404) {
          setDisabled(true);
          setOpps([]);
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as LeaderListResponse;
        setDisabled(false);
        setCounts(data.counts);
        setNextCursor(data.nextCursor);
        setOpps((prev) => (cursor ? [...prev, ...data.opportunities] : data.opportunities));
      } catch {
        setError(true);
        if (!cursor) toast.error("Failed to load opportunities.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void load(tab);
  }, [tab, load]);

  const reload = useCallback(() => void load(tab), [load, tab]);

  async function patchBody(id: string, body: Record<string, unknown>): Promise<string | null> {
    const res = await fetch(`/api/community/opportunities/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    return data.error ?? "request_failed";
  }

  /**
   * The image does NOT travel in the JSON body: the upload route needs a row
   * id, so a CREATE has to land first and the image goes up second. A failed
   * image never rolls the post back — the post is the valuable half, and the
   * poster can retry the image by editing. Hence a warning, not an error.
   */
  async function saveImage(id: string, image: File | "remove" | null): Promise<boolean> {
    if (image === null) return true;
    try {
      if (image === "remove") {
        const res = await fetch(`/api/community/opportunities/${id}/image`, {
          method: "DELETE",
        });
        return res.ok;
      }
      const body = new FormData();
      body.append("file", image);
      const res = await fetch(`/api/community/opportunities/${id}/image`, {
        method: "POST",
        body,
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function handleFormSubmit(
    values: OpportunityFormValues,
    image: File | "remove" | null,
  ) {
    setSaving(true);
    try {
      let imageTargetId: string | null = null;
      if (editing) {
        const err = await patchBody(editing.id, buildOpportunityBody(values, { includeKind: false }));
        if (err) {
          toast.error(err === "invalid_body" ? "Please check the form and try again." : "Couldn't save changes.");
          return;
        }
        imageTargetId = editing.id;
        toast.success("Post updated.");
      } else {
        const res = await fetch("/api/community/opportunities", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildOpportunityBody(values, { includeKind: true })),
        });
        if (res.status === 400) {
          toast.error("Please check the form and try again.");
          return;
        }
        if (res.status === 429) {
          toast.error("You're posting too fast. Try again in a moment.");
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const created = (await res.json().catch(() => ({}))) as { opportunity?: { id?: string } };
        imageTargetId = created.opportunity?.id ?? null;
        toast.success("Opportunity posted.");
      }
      if (imageTargetId && !(await saveImage(imageTargetId, image))) {
        toast.warning("The post saved, but the image didn't. Edit the post to try again.");
      }
      setFormOpen(false);
      setEditing(null);
      reload();
    } catch {
      toast.error("Couldn't save the post.");
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(o: LeaderOpp, status: "OPEN" | "CLOSED" | "REJECTED", successMsg: string) {
    setBusyId(o.id);
    try {
      const err = await patchBody(o.id, { status });
      if (err === "slots_full") {
        toast.warning("This opportunity is full. Raise the slot count to reopen it.");
        return;
      }
      if (err === "invalid_transition") {
        toast.error("That status change isn't allowed.");
        return;
      }
      if (err) {
        toast.error("Couldn't update the post.");
        return;
      }
      toast.success(successMsg);
      reload();
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/community/opportunities/${pendingDelete.id}`, {
        method: "DELETE",
      });
      if (res.status === 409) {
        toast.error("This post has applications. Close it instead.");
        setPendingDelete(null);
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      toast.success("Post deleted.");
      setPendingDelete(null);
      reload();
    } catch {
      toast.error("Couldn't delete the post.");
    } finally {
      setDeleting(false);
    }
  }

  function openCreate() {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(o: LeaderOpp) {
    setEditing(o);
    setFormOpen(true);
  }

  const editingValues: OpportunityFormValues | null = editing
    ? {
        title: editing.title,
        description: editing.description ?? "",
        niches: editing.niches,
        videoType: editing.videoType ?? "",
        payRange: editing.payRange ?? "",
        bonuses: editing.bonuses ?? "",
        deadline: toDateInputValue(editing.deadline),
        slots: editing.slots != null ? String(editing.slots) : "",
        externalLink: editing.externalLink ?? "",
        kind: editing.kind,
      }
    : null;

  return (
    <div>
      <div className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Handshake className="h-6 w-6 text-themed-dim" />
          <h1 className="text-2xl font-semibold text-themed">Opportunities</h1>
        </div>
        <Button variant="primary" size="sm" onClick={openCreate}>
          <Plus className="mr-1.5 h-4 w-4" />
          Post opportunity
        </Button>
      </div>

      <nav className="mb-6 flex gap-1 overflow-x-auto whitespace-nowrap border-b border-themed">
        {TABS.map(({ id, label, countKey }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
              tab === id
                ? "border-[var(--color-primary)] text-themed"
                : "border-transparent text-themed-muted hover:text-themed"
            }`}
          >
            {label} ({counts[countKey]})
          </button>
        ))}
      </nav>

      {loading ? (
        <div className="flex min-h-[30vh] items-center justify-center">
          <Spinner />
        </div>
      ) : disabled ? (
        <GlassCard>
          <p className="text-sm text-themed-muted">
            Opportunities is turned off for your community. Turn it back on in
            Settings → Features to start posting.
          </p>
        </GlassCard>
      ) : error ? (
        <p className="py-16 text-center text-themed-muted">
          Something went wrong loading opportunities. Please try again.
        </p>
      ) : opps.length === 0 ? (
        <p className="py-16 text-center text-themed-muted">{emptyLabel(tab)}</p>
      ) : (
        <div className="space-y-3">
          {opps.map((o) => (
            <div key={o.id} className="rounded-xl surface-card p-4">
              <div className="flex items-start justify-between gap-3">
                <LeaderOpportunitySummary opp={o} />

                <div className="flex shrink-0 items-center gap-1">
                  {tab === "PENDING" ? (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void changeStatus(o, "REJECTED", "Referral rejected.")}
                        disabled={busyId === o.id}
                      >
                        <X className="mr-1 h-3.5 w-3.5" />
                        Reject
                      </Button>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => void changeStatus(o, "OPEN", "Referral approved.")}
                        disabled={busyId === o.id}
                      >
                        <Check className="mr-1 h-3.5 w-3.5" />
                        Approve
                      </Button>
                    </>
                  ) : tab === "REJECTED" ? (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void changeStatus(o, "OPEN", "Referral re-approved.")}
                      disabled={busyId === o.id}
                    >
                      <RotateCcw className="mr-1 h-3.5 w-3.5" />
                      Re-approve
                    </Button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => openEdit(o)}
                        aria-label="Edit"
                        className="rounded-lg p-1.5 text-themed-dim transition hover:bg-themed-hover hover:text-themed"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      {tab === "OPEN" ? (
                        <button
                          type="button"
                          onClick={() => void changeStatus(o, "CLOSED", "Opportunity closed.")}
                          disabled={busyId === o.id}
                          aria-label="Close"
                          className="rounded-lg p-1.5 text-themed-dim transition hover:bg-themed-hover hover:text-themed disabled:opacity-50"
                        >
                          <EyeOff className="h-4 w-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void changeStatus(o, "OPEN", "Opportunity reopened.")}
                          disabled={busyId === o.id}
                          aria-label="Reopen"
                          className="rounded-lg p-1.5 text-themed-dim transition hover:bg-themed-hover hover:text-themed disabled:opacity-50"
                        >
                          <RotateCcw className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setPendingDelete(o)}
                        aria-label="Delete"
                        className="rounded-lg p-1.5 text-themed-dim transition hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] hover:text-[var(--color-danger)]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {(tab === "OPEN" || tab === "CLOSED") && (
                <OpportunityApplicationsPanel
                  opportunityId={o.id}
                  count={o.applicationCount}
                  onDecision={reload}
                />
              )}
            </div>
          ))}

          {nextCursor && (
            <div className="pt-2 text-center">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void load(tab, nextCursor)}
                isLoading={loadingMore}
              >
                Load more
              </Button>
            </div>
          )}
        </div>
      )}

      <OpportunityFormModal
        isOpen={formOpen}
        mode={editing ? "edit" : "create"}
        initial={editingValues}
        isSaving={saving}
        title={editing ? "Edit post" : "Post an opportunity"}
        submitLabel={editing ? "Save changes" : "Post"}
        showImage
        initialImageUrl={editing?.imageUrl ?? null}
        onClose={() => {
          if (saving) return;
          setFormOpen(false);
          setEditing(null);
        }}
        onSubmit={handleFormSubmit}
      />

      <Modal
        isOpen={!!pendingDelete}
        onClose={deleting ? () => {} : () => setPendingDelete(null)}
        title="Delete post?"
      >
        <div className="space-y-5">
          <p className="text-sm leading-relaxed text-themed-muted">
            Delete{" "}
            <span className="font-semibold text-themed">{pendingDelete?.title}</span>? This
            can't be undone. If it already has applications, close it instead.
          </p>
          <div className="flex justify-end gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => void confirmDelete()}
              isLoading={deleting}
            >
              Delete
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function emptyLabel(tab: OpportunityStatus): string {
  switch (tab) {
    case "OPEN":
      return 'No open opportunities yet. Click "Post opportunity" to add one.';
    case "PENDING":
      return "No referrals waiting for approval.";
    case "CLOSED":
      return "No closed opportunities.";
    case "REJECTED":
      return "No rejected referrals.";
  }
}
