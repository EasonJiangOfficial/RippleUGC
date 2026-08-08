"use client";

/**
 * Member-facing Opportunities view (mounted by CommunityMemberTabs like the
 * other member views — hence the exact `{ communityId }` signature). Members
 * browse OPEN posts with debounced search + kind/niche/videoType filters,
 * apply with an optional note, submit their own referral (which lands PENDING
 * for the leader to approve), and switch to an "Applied" list of their
 * applications. Backed by /api/community/[communityId]/opportunities(/…).
 *
 * A 404 from the list endpoint means the feature is off for this community.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Handshake, Plus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { OpportunityFormModal } from "./OpportunityFormModal";
import { OpportunityDetailModal } from "./OpportunityDetailModal";
import { ApplicationPill, MemberOpportunityCard } from "./MemberOpportunityCard";
import {
  buildOpportunityBody,
  COMPENSATION_UNSPECIFIED,
  fmtCompensation,
  fmtDeadline,
  isHttpUrl,
  memberSlotsLabel,
  type MemberListResponse,
  type MemberOpp,
  type MyApplication,
  type MyApplicationsResponse,
  type OpportunityFormValues,
  type OpportunityKind,
} from "./opportunities-shared";

type KindFilter = OpportunityKind | "ALL";
type View = "all" | "applied";

const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "OPPORTUNITY", label: "Opportunities" },
  { value: "REFERRAL", label: "Referrals" },
];

export function MemberOpportunitiesView({ communityId }: { communityId: string }) {
  const toast = useToast();
  const [view, setView] = useState<View>("all");

  // Browse state.
  const [opps, setOpps] = useState<MemberOpp[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState(false);

  // Filters.
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [kind, setKind] = useState<KindFilter>("ALL");
  const [niche, setNiche] = useState("");
  const [videoType, setVideoType] = useState("");

  // Applied list state.
  const [mine, setMine] = useState<MyApplication[]>([]);
  const [mineCursor, setMineCursor] = useState<string | null>(null);
  const [mineLoading, setMineLoading] = useState(false);
  const [mineMore, setMineMore] = useState(false);

  // Referral submit modal.
  const [submitOpen, setSubmitOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Detail modal (everything the collapsed card no longer shows).
  const [detailTarget, setDetailTarget] = useState<MemberOpp | null>(null);

  // Application form modal.
  const [applyTarget, setApplyTarget] = useState<MemberOpp | null>(null);
  const [applyNote, setApplyNote] = useState("");
  const [applying, setApplying] = useState(false);

  const base = `/api/community/${communityId}/opportunities`;

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  const loadBrowse = useCallback(
    async (cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError(false);
      try {
        const params = new URLSearchParams({ sort: "newest" });
        if (kind !== "ALL") params.set("kind", kind);
        if (niche) params.set("niche", niche);
        if (videoType.trim()) params.set("videoType", videoType.trim());
        if (debouncedQ.trim()) params.set("q", debouncedQ.trim());
        if (cursor) params.set("cursor", cursor);
        const res = await fetch(`${base}?${params.toString()}`);
        if (res.status === 404) {
          setDisabled(true);
          setOpps([]);
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as MemberListResponse;
        setDisabled(false);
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
    [base, kind, niche, videoType, debouncedQ, toast],
  );

  const loadMine = useCallback(
    async (cursor?: string) => {
      if (cursor) setMineMore(true);
      else setMineLoading(true);
      try {
        const params = new URLSearchParams();
        if (cursor) params.set("cursor", cursor);
        const qs = params.toString();
        const res = await fetch(`${base}/applications/mine${qs ? `?${qs}` : ""}`);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as MyApplicationsResponse;
        setMineCursor(data.nextCursor);
        setMine((prev) => (cursor ? [...prev, ...data.applications] : data.applications));
      } catch {
        toast.error("Failed to load your applications.");
      } finally {
        setMineLoading(false);
        setMineMore(false);
      }
    },
    [base, toast],
  );

  useEffect(() => {
    if (view === "all") void loadBrowse();
    else void loadMine();
  }, [view, loadBrowse, loadMine]);

  const allNiches = useMemo(
    () => Array.from(new Set(opps.flatMap((o) => o.niches))).sort(),
    [opps],
  );

  async function submitReferral(values: OpportunityFormValues) {
    setSubmitting(true);
    try {
      const res = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // kind/status are ignored server-side (member referrals always PENDING).
        body: JSON.stringify(buildOpportunityBody(values, { includeKind: false })),
      });
      if (res.status === 400) {
        toast.error("Please check the form and try again.");
        return;
      }
      if (res.status === 429) {
        toast.error("You're submitting too fast — try again in a moment.");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setSubmitOpen(false);
      toast.success("Submitted for approval.");
      if (view === "all") void loadBrowse();
    } catch {
      toast.error("Couldn't submit your referral.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitApply() {
    if (!applyTarget) return;
    setApplying(true);
    try {
      const res = await fetch(`${base}/${applyTarget.id}/applications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(applyNote.trim() ? { note: applyNote.trim() } : {}),
      });
      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(applyErrorMessage(data.error));
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      // Reflect the new PENDING application on the card (new array, no mutation).
      setOpps((prev) =>
        prev.map((o) =>
          o.id === applyTarget.id ? { ...o, myApplication: { status: "PENDING" } } : o,
        ),
      );
      setApplyTarget(null);
      setApplyNote("");
      toast.success("Applied · Pending");
    } catch {
      toast.error("Couldn't submit your application.");
    } finally {
      setApplying(false);
    }
  }

  /**
   * Open the APPLICATION FORM for one opportunity. This is the single entry
   * point — the collapsed card's Apply button and the detail modal's Apply
   * button both land here, so "Apply" always reaches the form that POSTs to
   * `/api/community/[communityId]/opportunities/[id]/applications`. Opening it
   * from the detail modal closes that modal first (one dialog at a time).
   */
  function openApply(o: MemberOpp) {
    setDetailTarget(null);
    setApplyTarget(o);
    setApplyNote("");
  }

  // "videoType · Due Jul 20 · 3 slots" under the application form's pay line.
  const applyMeta = applyTarget ? applyContext(applyTarget) : [];

  return (
    <div>
      <div className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Handshake className="h-5 w-5 text-themed-dim" />
          <h2 className="text-xl font-semibold text-themed">Opportunities</h2>
        </div>
        <Button variant="primary" size="sm" onClick={() => setSubmitOpen(true)}>
          <Plus className="mr-1.5 h-4 w-4" />
          Submit a referral
        </Button>
      </div>

      {/* All / Applied toggle */}
      <div className="mb-4 flex gap-2">
        {(["all", "applied"] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            aria-pressed={view === v}
            className={`rounded-full border px-4 py-1.5 text-sm transition ${
              view === v
                ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "border-themed text-themed-muted hover:border-themed"
            }`}
          >
            {v === "all" ? "All" : "Applied"}
          </button>
        ))}
      </div>

      {view === "all" && !disabled && (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search opportunities…"
              aria-label="Search opportunities"
              className="w-full rounded-full border border-themed surface-card px-4 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] sm:max-w-xs"
            />
            <select
              value={niche}
              onChange={(e) => setNiche(e.target.value)}
              aria-label="Filter by niche"
              className="rounded-full border border-themed surface-card px-3 py-2 text-sm text-themed-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
            >
              <option value="">All niches</option>
              {allNiches.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={videoType}
              onChange={(e) => setVideoType(e.target.value)}
              placeholder="Video type…"
              aria-label="Filter by video type"
              className="w-full rounded-full border border-themed surface-card px-4 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] sm:w-40"
            />
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            {KIND_FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setKind(f.value)}
                aria-pressed={kind === f.value}
                className={`rounded-full border px-3.5 py-1 text-sm transition ${
                  kind === f.value
                    ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                    : "border-themed text-themed-muted hover:border-themed"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="mt-6">
        {view === "applied"
          ? renderApplied()
          : loading
            ? (
                <div className="flex min-h-[30vh] items-center justify-center">
                  <Spinner />
                </div>
              )
            : disabled
              ? (
                  <p className="py-16 text-center text-themed-muted">
                    Opportunities isn&apos;t available in this community yet.
                  </p>
                )
              : error
                ? (
                    <p className="py-16 text-center text-themed-muted">
                      Something went wrong loading opportunities. Please try again.
                    </p>
                  )
                : opps.length === 0
                  ? (
                      <p className="py-16 text-center text-themed-muted">
                        No opportunities match those filters yet.
                      </p>
                    )
                  : (
                      <>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                          {opps.map((o) => (
                            <MemberOpportunityCard
                              key={o.id}
                              opp={o}
                              onApply={() => openApply(o)}
                              onOpenDetail={() => setDetailTarget(o)}
                            />
                          ))}
                        </div>
                        {nextCursor && (
                          <div className="pt-4 text-center">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void loadBrowse(nextCursor)}
                              isLoading={loadingMore}
                            >
                              Load more
                            </Button>
                          </div>
                        )}
                      </>
                    )}
      </div>

      {/* Submit a referral */}
      <OpportunityFormModal
        isOpen={submitOpen}
        mode="create"
        showKindToggle={false}
        isSaving={submitting}
        title="Submit a referral"
        submitLabel="Submit for approval"
        onClose={() => {
          if (submitting) return;
          setSubmitOpen(false);
        }}
        onSubmit={submitReferral}
      />

      {/* Detail — everything the collapsed card no longer shows. */}
      <OpportunityDetailModal
        opp={detailTarget}
        onClose={() => setDetailTarget(null)}
        onApply={openApply}
      />

      {/* THE application form. Both kinds submit it; a REFERRAL just carries
          the extra "the brief lives off-platform" framing (see below). */}
      <Modal
        isOpen={!!applyTarget}
        onClose={applying ? () => {} : () => setApplyTarget(null)}
        title={
          applyTarget
            ? `${applyTarget.kind === "REFERRAL" ? "Apply via referral" : "Apply"} — ${applyTarget.title}`
            : "Apply"
        }
      >
        <div className="space-y-4 text-left">
          {applyTarget && (
            <div className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
              <p className="font-mono text-mono-data font-medium tabular-nums text-themed">
                {fmtCompensation(applyTarget.payRange) ?? COMPENSATION_UNSPECIFIED}
              </p>
              {applyMeta.length > 0 && (
                <p className="mt-0.5 font-mono text-mono-data text-themed-dim">
                  {applyMeta.join(" · ")}
                </p>
              )}
            </div>
          )}

          {applyTarget?.kind === "REFERRAL" && (
            <p className="text-body-sm text-themed-muted">
              {isHttpUrl(applyTarget.externalLink)
                ? "This is a member referral, so the brief lives off-platform. Open it and follow the poster's steps, then send this application so your community leaders can track it."
                : "This is a member referral — another member surfaced this gig and your leaders approved it. Send this application so they can track it."}
            </p>
          )}

          {applyTarget && isHttpUrl(applyTarget.externalLink) && (
            <a
              href={applyTarget.externalLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-body-sm font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline"
            >
              Open the brief <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}

          <div>
            <label
              htmlFor="apply-note"
              className="mb-1.5 block text-left text-sm font-medium text-themed"
            >
              Note (optional)
            </label>
            <textarea
              id="apply-note"
              value={applyNote}
              onChange={(e) => setApplyNote(e.target.value)}
              maxLength={1000}
              rows={4}
              placeholder="Add a short pitch or relevant links…"
              className="w-full rounded-lg border border-themed surface-card px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
            />
          </div>
          <div className="flex justify-end gap-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setApplyTarget(null)}
              disabled={applying}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void submitApply()}
              isLoading={applying}
            >
              Send application
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );

  function renderApplied() {
    if (mineLoading) {
      return (
        <div className="flex min-h-[30vh] items-center justify-center">
          <Spinner />
        </div>
      );
    }
    if (mine.length === 0) {
      return (
        <p className="py-16 text-center text-themed-muted">
          You haven&apos;t applied to anything yet.
        </p>
      );
    }
    return (
      <>
        <div className="space-y-3">
          {mine.map((a) => {
            const closed =
              a.opportunity.effectiveStatus === "CLOSED" ||
              a.opportunity.effectiveStatus === "EXPIRED";
            return (
              <div
                key={a.id}
                className="flex items-start justify-between gap-3 rounded-xl surface-card p-4"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-themed">
                      {a.opportunity.title}
                    </h3>
                    {closed && (
                      <Badge variant="warning">
                        {a.opportunity.effectiveStatus === "EXPIRED" ? "Expired" : "Closed"}
                      </Badge>
                    )}
                  </div>
                  {a.note && (
                    <p className="mt-1 text-xs text-themed-muted">{a.note}</p>
                  )}
                  {fmtDeadline(a.opportunity.deadline) && (
                    <p className="mt-1 text-xs text-themed-dim">
                      Due {fmtDeadline(a.opportunity.deadline)}
                    </p>
                  )}
                </div>
                <ApplicationPill status={a.status} />
              </div>
            );
          })}
        </div>
        {mineCursor && (
          <div className="pt-4 text-center">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadMine(mineCursor)}
              isLoading={mineMore}
            >
              Load more
            </Button>
          </div>
        )}
      </>
    );
  }
}

/** The one-line "what am I applying to" context under the application form's pay line. */
function applyContext(opp: MemberOpp): string[] {
  const bits: string[] = [];
  if (opp.videoType) bits.push(opp.videoType);
  const deadline = fmtDeadline(opp.deadline);
  if (deadline) bits.push(`Due ${deadline}`);
  const slots = memberSlotsLabel(opp.slots, opp.full);
  if (slots) bits.push(slots);
  return bits;
}

function applyErrorMessage(error: string | undefined): string {
  switch (error) {
    case "already_applied":
      return "You already applied to this opportunity.";
    case "already_closed":
      return "This opportunity is closed.";
    case "deadline_passed":
      return "The deadline for this opportunity has passed.";
    case "slots_full":
      return "All slots for this opportunity are full.";
    default:
      return "Couldn't submit your application.";
  }
}
