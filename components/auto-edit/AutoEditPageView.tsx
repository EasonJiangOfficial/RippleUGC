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
import { AutoEditSendForms } from "@/components/auto-edit/AutoEditSendForms";
import { safeJson } from "@/lib/safe-json";
import { useToast } from "@/lib/toast-context";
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

type Tab = "deliveries" | "send";

export function AutoEditPageView({
  initialTab = "deliveries",
}: {
  /** Harness seam — never set by the real route (app/auto-edit/page.tsx). */
  readonly initialTab?: Tab;
} = {}) {
  const toast = useToast();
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
      <h1 className="text-heading-3 font-semibold text-themed">Auto Edit</h1>
      <p className="mt-1 text-sm text-themed-muted">
        Send clips to the editors, and find the finished cuts here, grouped
        into the batch they came from.
      </p>

      <div className="mt-6 mb-6 inline-flex rounded-xl border border-themed p-1">
        {(["deliveries", "send"] as const).map((t) => (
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
            {t === "deliveries" ? "Deliveries" : "Send to editors"}
          </button>
        ))}
      </div>

      {tab === "deliveries" ? (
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
