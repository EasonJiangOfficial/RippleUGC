"use client";

/**
 * EditingPageView - the three tabs of `/editing`, and the ONLY place on this
 * page that owns transport.
 *
 * Ported from V2's `AutoEditPageView`. Same split every editing surface in
 * this repo uses: transport lives here, pixels live in the three children,
 * every input arrives as a prop.
 *
 * ═══ QUEUE IS THE DEFAULT TAB ══════════════════════════════════════════════
 * Owner, 2026-08-14: *"add a editing page too showing all things editing in
 * que... all the jobs htey sent out, the finished ones, ect"*. The queue IS
 * the page he asked for, so landing anywhere else answers a question nobody
 * asked. Deliveries and the send form keep their tabs.
 *
 * ═══ ONE FETCH, TWO RENDERINGS ═════════════════════════════════════════════
 * The queue and the deliveries library read the SAME `requests` array, fetched
 * once. No second store, no cache, nothing to reconcile - so the two tabs
 * cannot disagree about a job.
 *
 * ═══ WHAT V2 HAD HERE AND MAIN DOES NOT ════════════════════════════════════
 * The `auto-edit-plan-gate` refusal plate ("this costs N credits, your plan
 * has none, see plans") is GONE, along with `EditRequestGateDto`. Access on
 * main is decided server-side in app/editing/require-assigned-editor.ts, so a
 * creator who reaches this component has already been admitted. There is no
 * balance to refuse them over.
 *
 * The withdraw-reason dialog is gone too: V2's reason codes existed to explain
 * which cancellations refunded credits. Withdraw is one confirmed click here.
 */
import { useCallback, useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { EditingQueue } from "@/components/editing/EditingQueue";
import { EditingDeliveryFolders } from "@/components/editing/EditingDeliveryFolders";
import { EditingSendForm } from "@/components/editing/EditingSendForm";
import {
  addDeliveryToPlanner,
  loadEditingRequests,
  requestEditingRevision,
  resolveDeliveryUrl,
  withdrawEditingRequest,
  type MutationResult,
} from "@/components/editing/editing-api";
import type {
  EditingCampaignDto,
  EditingRequestDto,
} from "@/components/editing/editing-contract";
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
import { useToast } from "@/lib/toast-context";

type Tab = "queue" | "deliveries" | "send";

const TABS: readonly Tab[] = ["queue", "deliveries", "send"] as const;

const TAB_LABEL: Record<Tab, string> = {
  queue: "Queue",
  deliveries: "Deliveries",
  send: "Send to your editor",
};

export function EditingPageView({
  /** Harness seam only. The real route (app/editing/page.tsx) never sets it. */
  initialTab = "queue",
}: {
  readonly initialTab?: Tab;
} = {}) {
  const toast = useToast();
  // Read-only "View as": the middleware refuses every non-GET while a leader
  // browses a creator's account, so the mutations render as an explanation
  // rather than as buttons that would 403 on click.
  const { impersonating } = useImpersonationStatus();
  const [requests, setRequests] = useState<EditingRequestDto[]>([]);
  const [campaigns, setCampaigns] = useState<EditingCampaignDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>(initialTab);
  /** Ids mid-action, so one row's controls disable without freezing the page. */
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    const payload = await loadEditingRequests();
    setRequests(payload.requests);
    setCampaigns(payload.campaigns);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const withBusy = useCallback(
    async (id: string, run: () => Promise<MutationResult>, done: string) => {
      setBusyIds((prev) => new Set(prev).add(id));
      try {
        const result = await run();
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success(done);
        await load();
      } finally {
        setBusyIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [load, toast],
  );

  /**
   * Download opens the signed URL the delivery endpoint mints. It is NOT run
   * through `withBusy`: nothing changes server-side, so there is no list to
   * reload and no success toast to fire at someone who just watched a download
   * start.
   */
  const handleDownload = useCallback(
    async (requestId: string) => {
      const url = await resolveDeliveryUrl(requestId);
      if (!url) {
        toast.error("Could not prepare that download.");
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    },
    [toast],
  );

  // The SAME sentence the row itself now carries (EditingQueue). The planner
  // row is created with `videoId: null`, so `hasUnacceptedEdit` holds it and it
  // never publishes until the creator opens the post and presses "Use this
  // video". A toast that says only "Added to your planner." is how someone adds
  // three deliveries and gets none of them posted.
  const handleAddToPlanner = useCallback(
    (requestId: string, campaignId: string) =>
      withBusy(
        requestId,
        () => addDeliveryToPlanner(requestId, campaignId),
        'Added to your planner. Open the post and press "Use this video" to publish it.',
      ),
    [withBusy],
  );

  const handleWithdraw = useCallback(
    (requestId: string) =>
      withBusy(
        requestId,
        () => withdrawEditingRequest(requestId),
        "Request withdrawn.",
      ),
    [withBusy],
  );

  const handleRequestRevision = useCallback(
    (requestId: string, note: string) =>
      withBusy(
        requestId,
        () => requestEditingRevision(requestId, note),
        "Sent back to your editor with your notes.",
      ),
    [withBusy],
  );

  if (!loaded) {
    return (
      <div className="flex items-center justify-center py-24">
        <RippleLoader label="Loading" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8" data-testid="editing-page">
      <h1 className="text-2xl font-semibold text-themed">Editing</h1>
      <p className="mt-1 text-sm text-themed-muted">
        Every video you have sent to your editor: what they are working on, what
        has come back, and what needs you.
      </p>

      <div
        role="tablist"
        aria-label="Editing views"
        className="mt-6 mb-6 inline-flex flex-wrap rounded-xl border border-themed p-1"
      >
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            data-testid={`editing-tab-${t}`}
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
        <EditingQueue
          requests={requests}
          campaigns={campaigns}
          busyIds={busyIds}
          canMutate={!impersonating}
          onDownload={handleDownload}
          onAddToPlanner={handleAddToPlanner}
          onWithdraw={handleWithdraw}
          onRequestRevision={handleRequestRevision}
          onStartSending={() => setTab("send")}
        />
      ) : tab === "deliveries" ? (
        <EditingDeliveryFolders
          requests={requests}
          campaigns={campaigns}
          busyIds={busyIds}
          canMutate={!impersonating}
          onDownload={handleDownload}
          onAddToPlanner={handleAddToPlanner}
          onStartSending={() => setTab("send")}
        />
      ) : (
        <EditingSendForm
          canMutate={!impersonating}
          onSent={() => {
            setTab("queue");
            void load();
          }}
        />
      )}
    </div>
  );
}
