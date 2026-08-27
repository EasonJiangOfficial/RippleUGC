"use client";

/**
 * AutoEditPageView — `/auto-edit`, THE DELIVERIES LIBRARY (owner, verbatim):
 * *"add a page for auto editnig where creators can upload clips for bulk vids
 * or single vid and send to editor and when the editor submits them it just
 * shows up on the eidting page in folders of batches, and you can download
 * the vids or add them to post planner"*
 *
 * ═══ WHY A NEW ROUTE, AND NOT `/editing` ═══════════════════════════════════
 * `/editing` (app/editing/page.tsx) is a 307 redirect that THREE creator
 * notification types (EDIT_REQUEST_DELIVERED, EDIT_REQUEST_RETURNED_TO_POOL,
 * EDIT_REQUEST_CANCELLED — lib/editor/notifications.ts) and a pre-2026-08-08
 * Stripe Checkout `success_url` still point at. That redirect is
 * LOAD-BEARING — read its own docblock before ever touching it — and reusing
 * the path for a real page would mean either breaking those old deep links or
 * threading a `?topup=success` special case through a page whose job has
 * nothing to do with credit top-ups. A fresh route leaves it untouched and
 * carries no such baggage.
 *
 * ═══ AND SINCE 2026-08-14 IT IS ALSO THE "Editing" NAV DESTINATION ═════════
 * Owner: *"add a editing page too showing all things editing in que, posts in
 * post planner that are using auto editing should sync with stuff in here, it
 * should just be kinda a different view"*, clarified as *"for the creator side,
 * all the jobs htey sent out, the finished ones, ect"*.
 *
 * That is the `queue` tab (components/auto-edit/AutoEditQueue.tsx) and it is
 * the DEFAULT tab, because the queue is the thing he asked for. "A different
 * view" is taken literally: the queue renders the SAME `requests` array this
 * component already fetched once from `GET /api/editing/requests` — the same
 * `listCreatorEditRequests` rows the deliveries tab groups into folders and the
 * planner row slideout narrows to one row. No second fetch, no second store,
 * nothing to keep in step.
 *
 * ═══ WHAT THIS PAGE IS, AND WHAT IT DELIBERATELY IS NOT ════════════════════
 * RAISING an edit request still happens where it already does — the
 * composer's Plan path and the planner row slideout
 * (components/editing/PostEditRequestPanel.tsx) — and this page does not
 * duplicate that board. It is the one thing that capability never had: a
 * library of what came BACK, grouped into the batch it arrived in, with
 * download and "add to planner". A single/bulk send form lives here too
 * (AutoEditSendForms) because the owner asked for it on this page
 * specifically, but it goes through the exact same
 * `POST /api/editing/requests` / `POST /api/posts/batch-plan` machinery the
 * composer and slideout already use.
 *
 * ═══ LITE IS REFUSED, NOT ABSENT (owner, 2026-08-15) ════════════════════════
 * *"make sure lite auto-editing in any of the flows is greyed out and shows that
 * they need to upgrade and allows them to skip it"*.
 *
 * ⚠️ SUPERSEDES the 2026-08-08 rule, kept here because it is what the code did:
 *
 *   > "LITE IS ABSENT, NOT REFUSED. `isEditingSurfaceHiddenForPlan` — LITE holds
 *   > zero credits and is outside the credit system entirely; the only path back
 *   > to editing is a plan change, which happens on the pricing surfaces."
 *
 * LITE now gets the SAME `auto-edit-plan-gate` refusal as FREE and a lapsed
 * trial: the reason in plain words (an edit costs credits, this plan has none)
 * and a "See plans" link. One refusal, every ineligible tier.
 */
import { useCallback, useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AutoEditDeliveryFolders } from "@/components/auto-edit/AutoEditDeliveryFolders";
import { AutoEditQueue } from "@/components/auto-edit/AutoEditQueue";
import { AutoEditSendForms } from "@/components/auto-edit/AutoEditSendForms";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
// PURE leaf, zero imports — safe in this client component, and the ONE list the
// server validates against. Restating these options here as JSX literals is how
// a client control drifts out of step with its own validator.
import {
  CREATOR_CANCEL_REASONS,
  EDIT_REQUEST_ISSUE_NOTE_MAX,
  ISSUE_REASON_OTHER,
} from "@/lib/editor/issue-reasons";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import type {
  CampaignDto,
  CreatorRequestDto,
  EditRequestGateDto,
} from "@/components/editing/edit-request-dto";

interface EditingRequestsResponse {
  gate?: EditRequestGateDto;
  requests?: CreatorRequestDto[];
  campaigns?: CampaignDto[];
}

/**
 * ⚠️ `queue` IS FIRST AND IS THE DEFAULT, because this page is now a NAV
 * DESTINATION rather than only a contextual link. Owner, 2026-08-14: *"add a
 * editing page too showing all things editing in que… all the jobs htey sent
 * out, the finished ones, ect"* — the queue IS the page he asked for, so
 * landing anywhere else would answer a question he did not ask. The deliveries
 * library and the send forms keep their tabs, unchanged.
 */
type Tab = "queue" | "deliveries" | "send";

const TAB_LABEL: Record<Tab, string> = {
  queue: "Queue",
  deliveries: "Deliveries",
  send: "Send to editors",
};

export function AutoEditPageView({
  initialTab = "queue",
}: {
  /** Harness seam — never set by the real route (app/auto-edit/page.tsx). */
  readonly initialTab?: Tab;
} = {}) {
  const toast = useToast();
  // Read-only "view as": the middleware refuses every non-GET while a leader
  // impersonates a creator, so the queue renders its mutations as an
  // explanation rather than as buttons that would 403 on click.
  const { impersonating } = useImpersonationStatus();
  const [gate, setGate] = useState<EditRequestGateDto | null>(null);
  const [requests, setRequests] = useState<CreatorRequestDto[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  /** The request whose withdraw dialog is open, or null. */
  const [cancelId, setCancelId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/editing/requests");
      if (!res.ok) return;
      const body = await safeJson<EditingRequestsResponse>(res);
      if (body?.gate) setGate(body.gate);
      setRequests(body?.requests ?? []);
      setCampaigns(body?.campaigns ?? []);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const withBusy = useCallback(async (id: string, fn: () => Promise<void>) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await fn();
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }, []);

  const handleDownload = useCallback(
    (requestId: string) =>
      withBusy(requestId, async () => {
        try {
          const res = await fetch(`/api/editing/requests/${requestId}/delivery`);
          const body = await safeJson<{ url?: string; error?: string }>(res);
          if (!res.ok || !body?.url) {
            toast.error(body?.error ?? "Couldn't prepare that download.");
            return;
          }
          window.open(body.url, "_blank", "noopener,noreferrer");
        } catch {
          toast.error("Couldn't prepare that download.");
        }
      }),
    [toast, withBusy],
  );

  const handleAddToPlanner = useCallback(
    (requestId: string, campaignId: string) =>
      withBusy(requestId, async () => {
        try {
          const res = await fetch(
            `/api/editing/requests/${requestId}/add-to-planner`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ campaignId }),
            },
          );
          const body = await safeJson<{ error?: string }>(res);
          if (!res.ok) {
            toast.error(body?.error ?? "Couldn't put that video on the planner.");
            return;
          }
          toast.success("Added to the planner.");
          await load();
        } catch {
          toast.error("Couldn't put that video on the planner.");
        }
      }),
    [load, toast, withBusy],
  );

  /**
   * The withdraw BUTTON no longer withdraws — it asks why first, and the
   * reason is OPTIONAL. `CREATOR_CANCEL_REASONS` exists so "nobody claimed it
   * fast enough" and "I uploaded the wrong footage" stop looking like the same
   * event, but a creator withdrawing their OWN request owes nobody an
   * explanation: the dialog's Skip button withdraws with no body at all.
   */
  const handleWithdraw = useCallback(async (requestId: string) => {
    setCancelId(requestId);
  }, []);

  const confirmWithdraw = useCallback(
    (requestId: string, reasonCode: string | null, reasonNote: string) => {
      setCancelId(null);
      return withBusy(requestId, async () => {
        try {
          const res = await fetch(`/api/editing/requests/${requestId}`, {
            method: "DELETE",
            // Skipped ⇒ NO body and no content-type, exactly as before this
            // dialog existed. The route reads the reason as optional.
            ...(reasonCode
              ? {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    reasonCode,
                    reasonNote: reasonNote.trim() || undefined,
                  }),
                }
              : {}),
          });
          const body = await safeJson<{ error?: string; refundedCredits?: number }>(res);
          if (!res.ok) {
            toast.error(body?.error ?? "Couldn't withdraw that request.");
            return;
          }
          // Never announce a refund that did not happen: an unclaimed request
          // refunds, a request that already cost the platform an editor may
          // not, and "0 credits refunded" is a worse lie than saying nothing.
          toast.success(
            body?.refundedCredits
              ? `Request withdrawn. ${body.refundedCredits} credits refunded.`
              : "Request withdrawn.",
          );
          await load();
        } catch {
          toast.error("Couldn't withdraw that request.");
        }
      });
    },
    [load, toast, withBusy],
  );

  /**
   * Reject a delivered cut and ask for a remake. PATCH on the request itself
   * (app/api/editing/requests/[id]/route.ts) — no new endpoint, and no credit
   * call anywhere on the path, because a revision is free.
   */
  const handleRequestRevision = useCallback(
    (requestId: string, note: string) =>
      withBusy(requestId, async () => {
        try {
          const res = await fetch(`/api/editing/requests/${requestId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ note }),
          });
          const body = await safeJson<{ error?: string; revisionNumber?: number }>(res);
          if (!res.ok) {
            toast.error(body?.error ?? "Couldn't send that back to the editor.");
            return;
          }
          toast.success("Sent back to your editor with your notes.");
          await load();
        } catch {
          toast.error("Couldn't send that back to the editor.");
        }
      }),
    [load, toast, withBusy],
  );

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-24">
        <RippleLoader label="Loading" />
      </div>
    );
  }

  // ⛳ ONE REFUSAL FOR EVERY INELIGIBLE TIER, LITE INCLUDED.
  //
  // A LITE-ONLY plate used to sit above this ("This page isn't part of your
  // plan.") behind `isEditingSurfaceHiddenForPlan`. It is GONE. The owner's
  // 2026-08-15 ruling is that LITE sees the feature, the reason and the way to
  // get it — never a blank no — and that predicate now answers false for every
  // plan (lib/editor/editing-surface.ts), so the branch was also dead code.
  if (gate && !gate.planEligible) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <div
          className="rounded-xl border border-themed bg-[var(--surface)] p-6 text-center"
          data-testid="auto-edit-plan-gate"
        >
          {/* ⚠️ ONE TEMPLATE LITERAL, NOT JSX TEXT AROUND `{gate.requiredCredits}`.
              Written the obvious way first, it SHIPPED AS "costs 4credits" in a
              real browser — the space between the expression and the following
              text was eaten in the server render, while jsdom kept it, so the
              unit test passed and only the screenshot caught it. A single string
              cannot lose a space. */}
          <p className="text-body-sm text-themed leading-relaxed">
            {`Editor requests are on Pro and Max. Having an editor cut a video costs ${gate.requiredCredits} credits, and your plan doesn't include credits — so nothing can be sent from here yet. Planning and posting your own videos carries on as normal.`}
          </p>
          <a
            href="/pricing"
            className="mt-3 inline-block text-caption font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            See plans
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8" data-testid="auto-edit-page">
      <h1 className="text-heading-3 font-semibold text-themed">Editing</h1>
      <p className="mt-1 text-body-sm text-themed-muted">
        Every video you have sent to a Ripple editor: what they are working on,
        what has come back, and what needs you.
      </p>

      <div className="mt-6 mb-6 inline-flex rounded-xl border border-themed p-1">
        {(["queue", "deliveries", "send"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            data-testid={`auto-edit-tab-${t}`}
            className={`rounded-lg px-4 py-1.5 text-caption font-medium transition-colors ${
              tab === t
                ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {tab === "queue" ? (
        <AutoEditQueue
          requests={requests}
          campaigns={campaigns}
          busyIds={busyIds}
          onDownload={handleDownload}
          onAddToPlanner={handleAddToPlanner}
          onWithdraw={handleWithdraw}
          onRequestRevision={handleRequestRevision}
          onLateChoiceDone={load}
          onStartSending={() => setTab("send")}
          canMutate={!impersonating}
        />
      ) : tab === "deliveries" ? (
        <AutoEditDeliveryFolders
          requests={requests}
          campaigns={campaigns}
          onDownload={handleDownload}
          onAddToPlanner={handleAddToPlanner}
          busyIds={busyIds}
          onStartSending={() => setTab("send")}
        />
      ) : (
        <AutoEditSendForms
          gate={gate}
          onSent={() => {
            setTab("deliveries");
            void load();
          }}
        />
      )}

      {cancelId && (
        <CreatorCancelDialog
          title={
            requests.find((r) => r.id === cancelId)?.title ?? "this request"
          }
          onClose={() => setCancelId(null)}
          onConfirm={(reasonCode, reasonNote) =>
            void confirmWithdraw(cancelId, reasonCode, reasonNote)
          }
        />
      )}
    </div>
  );
}

/**
 * Why are you withdrawing? — OPTIONAL, and it says so.
 *
 * ⚠️ BOTH BUTTONS WITHDRAW. "Skip" skips the REASON, not the withdrawal, and
 * the copy says that in as many words: a creator who reads "Skip" as "never
 * mind" and loses their request would be the dialog's fault. Closing the box
 * (X, Escape, backdrop) is the way out.
 *
 * The one place the note is mandatory is `OTHER`, mirroring the server's
 * `validateIssueReason` — "something else" with no sentence carries no
 * information, which is the whole reason a reason is captured at all.
 */
function CreatorCancelDialog({
  title,
  onClose,
  onConfirm,
}: {
  title: string;
  onClose: () => void;
  onConfirm: (reasonCode: string | null, reasonNote: string) => void;
}) {
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const noteRequired = code === ISSUE_REASON_OTHER;
  const canConfirm =
    code !== "" && (!noteRequired || note.trim() !== "");

  return (
    <Modal isOpen onClose={onClose} title="Withdraw this request?">
      <div className="flex flex-col gap-5">
        <p className="text-body-sm leading-relaxed text-themed-muted">
          <span className="font-medium text-themed">{title}</span> will be
          withdrawn and any credits it is holding go back to your balance.
          Telling us why is optional: both buttons below withdraw it. Close
          this box to keep the request.
        </p>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-mono text-micro uppercase text-themed-dim">
            Why? (optional)
          </legend>
          {CREATOR_CANCEL_REASONS.map((opt) => (
            <label
              key={opt.code}
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-body-sm transition-colors ${
                code === opt.code
                  ? "border-[var(--color-primary)] text-themed"
                  : "border-themed text-themed-muted hover:text-themed"
              }`}
            >
              <input
                type="radio"
                name="creator-cancel-reason"
                value={opt.code}
                checked={code === opt.code}
                onChange={() => setCode(opt.code)}
                data-testid={`creator-cancel-reason-${opt.code}`}
                // Same UA-painted-radio problem the release dialog hit in dark
                // mode: without a declared color-scheme every UNCHECKED radio
                // renders as a solid white dot on a dark surface.
                className="mt-0.5 shrink-0 accent-[var(--color-primary)] [color-scheme:light] dark:[color-scheme:dark]"
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label
              htmlFor="creator-cancel-note"
              className="font-mono text-micro uppercase text-themed-dim"
            >
              {noteRequired ? "Tell us what happened (required)" : "Anything to add? (optional)"}
            </label>
            <span className="text-caption tabular-nums text-themed-dim">
              {note.length}/{EDIT_REQUEST_ISSUE_NOTE_MAX}
            </span>
          </div>
          <textarea
            id="creator-cancel-note"
            rows={3}
            value={note}
            maxLength={EDIT_REQUEST_ISSUE_NOTE_MAX}
            onChange={(e) => setNote(e.target.value)}
            data-testid="creator-cancel-note"
            className="glass-input w-full resize-none px-3 py-2 text-body-sm"
          />
        </div>

        <div className="flex flex-wrap justify-end gap-3">
          <Button
            variant="secondary"
            size="sm"
            data-testid="creator-cancel-skip"
            onClick={() => onConfirm(null, "")}
          >
            Skip
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={!canConfirm}
            data-testid="creator-cancel-confirm"
            onClick={() => onConfirm(code, note)}
          >
            Cancel request
          </Button>
        </div>
      </div>
    </Modal>
  );
}
