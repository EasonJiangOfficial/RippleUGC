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
 * ═══ LITE IS ABSENT, NOT REFUSED ════════════════════════════════════════════
 * `isEditingSurfaceHiddenForPlan` (lib/editor/editing-surface.ts) — LITE holds
 * zero credits and is outside the credit system entirely; the only path back
 * to editing is a plan change, which happens on the pricing surfaces. Mirrors
 * `PostEditRequestSection`'s own guard exactly, off the same server-resolved
 * EFFECTIVE plan.
 */
import { useCallback, useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AutoEditDeliveryFolders } from "@/components/auto-edit/AutoEditDeliveryFolders";
import { AutoEditQueue } from "@/components/auto-edit/AutoEditQueue";
import { AutoEditSendForms } from "@/components/auto-edit/AutoEditSendForms";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { isEditingSurfaceHiddenForPlan } from "@/lib/editor/editing-surface";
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

  const handleWithdraw = useCallback(
    (requestId: string) =>
      withBusy(requestId, async () => {
        try {
          const res = await fetch(`/api/editing/requests/${requestId}`, {
            method: "DELETE",
          });
          const body = await safeJson<{ error?: string; refundedCredits?: number }>(res);
          if (!res.ok) {
            toast.error(body?.error ?? "Couldn't withdraw that request.");
            return;
          }
          toast.success(
            body?.refundedCredits
              ? `Withdrawn. ${body.refundedCredits} credits went back to your balance.`
              : "Withdrawn.",
          );
          await load();
        } catch {
          toast.error("Couldn't withdraw that request.");
        }
      }),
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

  // ⛳ LITE HAS NO SURFACE HERE AT ALL — same rule, same predicate,
  // `PostEditRequestSection` applies inside the slideout. Keyed off the
  // server-resolved EFFECTIVE plan.
  if (gate && isEditingSurfaceHiddenForPlan(gate.plan)) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center" data-testid="auto-edit-lite-absent">
        <p className="text-sm text-themed-muted">
          This page isn&apos;t part of your plan.
        </p>
      </div>
    );
  }

  if (gate && !gate.planEligible) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16">
        <div
          className="rounded-xl border border-themed bg-[var(--surface)] p-6 text-center"
          data-testid="auto-edit-plan-gate"
        >
          <p className="text-sm text-themed leading-relaxed">
            Editor requests are on Pro and Max. Send your raw footage to
            Ripple&apos;s editors and the finished cuts land here.
          </p>
          <a
            href="/pricing"
            className="mt-3 inline-block text-xs font-medium text-[var(--link)] hover:text-[var(--color-primary-hover)]"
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
      <p className="mt-1 text-sm text-themed-muted">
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
            className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-colors ${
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
    </div>
  );
}
