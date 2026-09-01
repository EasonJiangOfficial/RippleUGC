"use client";

/**
 * AdminPartnerCallsTab — WHO IS WAITING FOR A PARTNER CALL, AND SINCE WHEN.
 *
 * Owner, verbatim (2026-08-15): *"Also require a booked meeting for each new
 * boosted campaigns set up, book a call each time to connect accounts on
 * boosted campaigns"*.
 *
 * ═══ WHY A QUEUE IS PART OF THE FEATURE, NOT AN EXTRA ══════════════════════
 * The partner-call marker is SELF-ATTESTED and always will be — Google
 * appointment schedules publish no webhook, so "did they book?" is
 * unobservable (lib/creator/partner-call.ts's module header makes the full
 * argument for choosing self-attestation over a staff-set flag). The stated
 * defence there is that the product never pretends the marker is verified.
 * That defence was only half-built: nothing anywhere showed staff who was
 * waiting, so a creator who attested and was never called, or who never
 * attested at all, was invisible — while the owner paid the partner $25/month
 * for the campaign either way. This screen is the other half.
 *
 * ⚠️ ROWS ARE CAMPAIGNS, NOT CREATORS, because the call is. One creator with
 * three unset-up boosted campaigns is three rows — three calls, three sets of
 * accounts to attach.
 *
 * ═══ 2026-08-26 — THE MARK LIVES HERE NOW ══════════════════════════════════
 * Owner, verbatim: *"on the creator side you cant mark the call as booked from
 * creator side, the admin partner can only do that"*.
 *
 * This tab used to argue against a "mark done" button on the grounds that it
 * would be a SECOND truth beside the creator's attestation. The creator's
 * attestation is gone, so there is only one truth left and this is where it is
 * written: POST /api/admin/partner-calls, behind the PARTNER_CALLS capability
 * (lib/admin/capabilities.ts). A partner account reaches this tab and nothing
 * else in the panel.
 *
 * A deal still ALSO drops out of the queue by itself when an account is
 * attached on the Boosted Accounts tab — that remains the real completion
 * event; this button is for the gap between the call and the attach.
 *
 * ═══ THE UN-MIGRATED STATE IS THE STATE THIS SHIPS INTO ════════════════════
 * `Campaign.fulfilment` and `Campaign.partnerCallBookedAt` are both
 * written-but-unapplied migrations today. The API answers that case with
 * `available: false` and an empty queue rather than a 500 — this component
 * renders it as an explicit banner, never as a silent empty state that looks
 * identical to "nobody is waiting".
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CalendarCheck, Hourglass, PhoneCall, RefreshCw } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface QueueRow {
  campaignId: string;
  campaignName: string;
  creatorId: string;
  creatorName: string | null;
  creatorEmail: string | null;
  boostedAt: string | null;
  bookedAt: string | null;
  status: "AWAITING_BOOKING" | "BOOKED";
}

/**
 * ⛳ A BOOST REQUEST WAITING ON THE OWNER. Nothing has been charged.
 *
 * ⛔ KEPT IN ITS OWN STATE AND ITS OWN SECTION, never appended to `rows`.
 * These two lists mean opposite things about money: `QueueRow` is a deal the
 * owner is ALREADY paying a partner $25/month for, `PendingRow` is a deal
 * nobody has paid a cent on. Merging them is how a pending deal starts looking
 * billed — see `Campaign.boostRequestedAt`'s schema doc.
 */
interface PendingRow {
  campaignId: string;
  campaignName: string;
  creatorId: string;
  creatorName: string | null;
  creatorEmail: string | null;
  requestedAt: string | null;
  bookedAt: string | null;
}

type StatusFilter = "ALL" | "AWAITING_BOOKING" | "BOOKED";

const FILTERS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
  { id: "ALL", label: "All waiting" },
  { id: "AWAITING_BOOKING", label: "No booking yet" },
  { id: "BOOKED", label: "Call booked" },
];

/** Whole days between `iso` and now. Null-safe; never negative. */
function daysWaiting(iso: string | null): number | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
}

export default function AdminPartnerCallsTab() {
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [pending, setPending] = useState<PendingRow[]>([]);
  const [pendingTruncated, setPendingTruncated] = useState(false);
  const [awaitingBooking, setAwaitingBooking] = useState(0);
  const [booked, setBooked] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [available, setAvailable] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("ALL");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const qs = filter === "ALL" ? "" : `?status=${filter}`;
      const res = await fetch(`/api/admin/partner-calls${qs}`, { cache: "no-store" });
      if (!res.ok) {
        // NEVER an empty list on failure — an empty queue and an unreadable
        // queue look identical on screen and mean opposite things.
        setLoadError("Could not load the partner call queue.");
        return;
      }
      const data = await res.json();
      setRows(Array.isArray(data.queue) ? data.queue : []);
      // ⛔ READ FROM ITS OWN KEY. Never spread into `rows`.
      setPending(Array.isArray(data.pending) ? data.pending : []);
      setPendingTruncated(Boolean(data.pendingTruncated));
      setAwaitingBooking(data.awaitingBooking ?? 0);
      setBooked(data.booked ?? 0);
      setTruncated(Boolean(data.truncated));
      setAvailable(data.available !== false);
    } catch {
      setLoadError("Could not load the partner call queue.");
    } finally {
      setLoading(false);
    }
  }, [filter]);

  /** The partner's statement. `booked: false` is the mis-tap undo. */
  const mark = useCallback(
    async (campaignId: string, booked: boolean) => {
      setSavingId(campaignId);
      setLoadError(null);
      try {
        const res = await fetch("/api/admin/partner-calls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ campaignId, booked }),
        });
        if (!res.ok) {
          setLoadError("Could not save that. Please try again.");
          return;
        }
        // ⛳ THE CALL IS MARKED **AND** THE PENDING BOOST WAS ATTEMPTED. A
        // refusal here (no credits, entitlement full) is the partner's to see:
        // the tick landed, but the deal is still NOT on the paid rail, and a
        // silent green row would tell them the opposite. The creator gets the
        // same news in their inbox — see `activatePendingBoost`.
        const body = (await res.json().catch(() => null)) as {
          boostActivation?: { status?: string; message?: string } | null;
        } | null;
        const activation = body?.boostActivation ?? null;
        // ⚠️ AFTER `load()`, never before: `load()` clears `loadError` on entry,
        // so setting it first would wipe the one message that matters.
        await load();
        if (activation?.status === "FAILED") {
          setLoadError(
            `Call marked, but boosting could not start: ${activation.message ?? "unknown reason"}`,
          );
        }
      } catch {
        setLoadError("Could not save that. Please try again.");
      } finally {
        setSavingId(null);
      }
    },
    [load],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <PhoneCall className="h-5 w-5" aria-hidden="true" />
            Partner calls
          </h2>
          {/* ⚠️ DESCRIBES THE WHOLE TAB, NOT THE BILLED QUEUE. It used to say
              "paid for but no account attached yet", which is true of the
              second list only — and once the pending list moved in above it,
              that sentence sat directly over rows nobody has paid for and
              labelled them the opposite of what they are. Each list now
              carries its own description. */}
          <p className="text-muted-foreground mt-1 text-sm">
            Two lists, kept apart on purpose: boost requests nobody has acted on, and boosted
            UGC Deals already being paid for that still need their accounts attached.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="border-border hover:bg-muted inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm disabled:opacity-50"
        >
          {loading ? (
            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          )}
          Refresh
        </button>
      </div>

      {!available && (
        <Card className="border-[var(--warning-fill)] p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--warning-fill)]" aria-hidden="true" />
            <div className="text-sm">
              <p className="font-medium">Boosted UGC Deals are not switched on here yet.</p>
              <p className="text-muted-foreground mt-1">
                The <code>{"Campaign.fulfilment"}</code> and{" "}
                <code>{"Campaign.partnerCallBookedAt"}</code> migrations have not been applied to this
                database, so there is nothing to queue. This is not an error and the list below is
                not evidence that nobody is waiting.
              </p>
            </div>
          </div>
        </Card>
      )}

      {loadError && (
        <Card className="border-destructive/40 bg-destructive/5 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="text-destructive mt-0.5 h-5 w-5 shrink-0"
              aria-hidden="true"
            />
            <p className="text-sm">{loadError}</p>
          </div>
        </Card>
      )}

      {/* ── Waiting on you ───────────────────────────────────────────────────
          ⛔ A SEPARATE SECTION, ABOVE THE BILLED QUEUE AND VISIBLY NOT PART OF
          IT. Nothing in here is charged, counted against a plan entitlement, or
          seen by the monthly sweep — `Campaign.fulfilment` is still NORMAL. It
          is a decision the owner has not taken, and the reason it exists is
          that one such request sat unseen for days with no surface anywhere.
          The billed queue below starts at its own heading. */}
      {!loading && pending.length > 0 && (
        <section data-testid="pending-boost-section" className="space-y-2">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold">
              <Hourglass className="h-4 w-4" aria-hidden="true" />
              Waiting on you
              <span className="rounded-full bg-[var(--warning-fill)] px-2 py-0.5 text-xs text-[var(--warning-fill-label)]">
                {pending.length}
              </span>
            </h3>
            <p className="text-muted-foreground mt-1 text-sm">
              Creators who chose Boosted and never completed the purchase. Nothing has been
              charged, no partner rail is set up, and these are not in the paid list below.
            </p>
          </div>
          {pending.map((r) => {
            const waiting = daysWaiting(r.requestedAt);
            return (
              <Card
                key={r.campaignId}
                data-testid="pending-boost-row"
                className="border-[var(--warning-fill)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{r.campaignName}</p>
                      <span className="rounded-full bg-[var(--warning-fill)] px-2 py-0.5 text-xs text-[var(--warning-fill-label)]">
                        Not charged yet
                      </span>
                    </div>
                    <p className="text-muted-foreground mt-1 truncate text-sm">
                      {r.creatorName ?? "Unnamed creator"}
                      {r.creatorEmail ? ` · ${r.creatorEmail}` : ""}
                    </p>
                  </div>
                  <div className="text-muted-foreground shrink-0 text-right text-xs">
                    <p>
                      Requested {formatDate(r.requestedAt)}
                      {waiting !== null && (
                        <>
                          {" · "}
                          <span
                            className={
                              waiting >= 3 ? "font-semibold text-[var(--warning-fill)]" : ""
                            }
                          >
                            {waiting}d waiting
                          </span>
                        </>
                      )}
                    </p>
                    <p className="mt-1 flex items-center justify-end gap-1">
                      <CalendarCheck className="h-3 w-3" aria-hidden="true" />
                      {r.bookedAt ? `Call marked ${formatDate(r.bookedAt)}` : "No call booked"}
                    </p>
                  </div>
                </div>
                {/* ⛔ READ-ONLY, AND THERE IS DELIBERATELY NO BUTTON HERE.
                    An admin action that charged these rows was deleted on
                    2026-08-31 along with `activatePendingBoost` — see that
                    tombstone in lib/plan/boosted-campaign-billing.ts. Boosting
                    now charges when the CREATOR presses the button, so a row
                    here is somebody who started and never finished a purchase,
                    and taking their money from this screen would be charging
                    for a sale that was never made. The queue REPORTS them; the
                    creator completes it from their own boost flow. */}
                <p className="text-muted-foreground mt-3 text-xs italic">
                  Nothing to do here. Boosting is charged when the creator confirms it in
                  their own boost flow, so this is a purchase they started and did not
                  finish. Reach out if it has been sitting a while.
                </p>
              </Card>
            );
          })}
          {pendingTruncated && (
            <p className="text-muted-foreground p-2 text-center text-xs">
              Showing the 200 longest-waiting requests. There are more.
            </p>
          )}
        </section>
      )}

      <div>
        <h3 className="text-base font-semibold">Paid for, not set up</h3>
        <p className="text-muted-foreground mt-1 text-sm">
          Boosted and billed. These need a call so their accounts can be attached.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Card className="p-4">
          <p className="text-muted-foreground text-micro uppercase">No booking yet</p>
          <p className="mt-1 text-2xl font-semibold">{awaitingBooking}</p>
          <p className="text-muted-foreground mt-1 text-xs">
            Paying for the partner rail, nobody has claimed a call.
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-muted-foreground text-micro uppercase">Call booked</p>
          <p className="mt-1 text-2xl font-semibold">{booked}</p>
          <p className="text-muted-foreground mt-1 text-xs">
A partner marked the call. Attach their accounts on the call.
          </p>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={`rounded-full border px-3 py-1 text-sm ${
              filter === f.id
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border hover:bg-muted"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {loading ? (
        <Card className="text-muted-foreground p-8 text-center text-sm">Loading…</Card>
      ) : rows.length === 0 ? (
        <Card className="text-muted-foreground p-8 text-center text-sm">
          {available
            ? "Nobody is waiting for a partner call."
            : "Nothing to show until the migrations are applied."}
        </Card>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => {
            const waiting = daysWaiting(r.boostedAt);
            return (
              <Card key={r.campaignId} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{r.campaignName}</p>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          r.status === "BOOKED"
                            ? "bg-[var(--success-fill)] text-[var(--success-fill-label)]"
                            : "bg-[var(--warning-fill)] text-[var(--warning-fill-label)]"
                        }`}
                      >
                        {r.status === "BOOKED" ? "Call booked" : "No booking yet"}
                      </span>
                    </div>
                    <p className="text-muted-foreground mt-1 truncate text-sm">
                      {r.creatorName ?? "Unnamed creator"}
                      {r.creatorEmail ? ` · ${r.creatorEmail}` : ""}
                    </p>
                  </div>
                  <div className="text-muted-foreground shrink-0 text-right text-xs">
                    <p>
                      Boosted {formatDate(r.boostedAt)}
                      {waiting !== null && (
                        <>
                          {" · "}
                          <span className={waiting >= 7 ? "font-semibold text-[var(--warning-fill)]" : ""}>
                            {waiting}d waiting
                          </span>
                        </>
                      )}
                    </p>
                    {r.bookedAt && (
                      <p className="mt-1 flex items-center justify-end gap-1">
                        <CalendarCheck className="h-3 w-3" aria-hidden="true" />
                        Marked booked {formatDate(r.bookedAt)}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-3">
                  <button
                    type="button"
                    data-testid="partner-call-mark"
                    disabled={savingId === r.campaignId}
                    onClick={() => void mark(r.campaignId, r.status !== "BOOKED")}
                    className="border-border hover:bg-muted rounded-full border px-3 py-1 text-xs disabled:opacity-50"
                  >
                    {r.status === "BOOKED" ? "Undo, the call was not booked" : "Mark the call as booked"}
                  </button>
                </div>
                {r.status === "BOOKED" && (
                  // ⚠️ THE CAVEAT TRAVELS WITH THE MARKER, EVERY TIME IT IS
                  // RENDERED. Staff must never read this column as a confirmed
                  // booking — see PARTNER_CALL_SELF_ATTESTED_NOTE.
                  <p className="text-muted-foreground mt-3 text-xs italic">
                    A partner marked this call as booked.
                  </p>
                )}
              </Card>
            );
          })}
          {truncated && (
            <p className="text-muted-foreground p-2 text-center text-xs">
              Showing the 200 longest-waiting UGC Deals. There are more.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
