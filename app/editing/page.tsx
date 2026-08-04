"use client";

/**
 * /editing — the creator edit-request page (owner spec Q12.5).
 *
 * This file is TRANSPORT ONLY. Every pixel lives in
 * `components/editing/EditRequestBoard.tsx`, which takes all of its data as
 * props — that separation is what lets the visual harness render the REAL
 * component for states (insufficient credits, timed-out + refunded, delivered)
 * that cannot be produced against a local database.
 *
 * `/editing` is also the `linkUrl` the domain layer's creator notifications
 * already point at (`notifyCreatorRequestDelivered`,
 * `notifyCreatorRequestCancelled` in lib/editor/requests.ts), so this page is
 * the destination those links were written for.
 *
 * ═══ THE UPLOAD IS TWO-PHASE, AND THE CLIENT NEVER NAMES A KEY ═════════════
 *   1. POST /api/editing/requests/upload-url → a presigned PUT for a
 *      SERVER-DERIVED key, with the exact byte length bound into the signature.
 *   2. PUT straight to S3.
 *   3. Submit sends only the returned `storagePath`s. The server re-reads each
 *      object with `HeadObject` and records what S3 actually holds.
 *
 * The browser therefore cannot influence the stored `contentType`, `sizeBytes`,
 * `filename`, or `kind` of any ingredient.
 */
import { useCallback, useEffect, useState } from "react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { startCreditTopup } from "@/components/credits/start-topup";
import { useToast } from "@/lib/toast-context";
import {
  EditRequestBoard,
  type CampaignDto,
  type CreatorRequestDto,
  type EditRequestGateDto,
  type StagedIngredient,
  type SubmitPayload,
} from "@/components/editing/EditRequestBoard";

interface BoardResponse {
  gate: EditRequestGateDto;
  requests: CreatorRequestDto[];
  campaigns: CampaignDto[];
}

export default function EditingPage() {
  const toast = useToast();
  const [data, setData] = useState<BoardResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/editing/requests");
      if (!res.ok) {
        setLoadError("Couldn't load your editing requests.");
        return;
      }
      setData((await res.json()) as BoardResponse);
      setLoadError(null);
    } catch {
      setLoadError("Couldn't load your editing requests.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Upload ONE ingredient. Throws with a human message on refusal so the board
   * can surface it — the presign route's `reason`/`error` pair is already
   * user-facing copy (unsupported type, too large, too many).
   */
  const uploadIngredient = useCallback(
    async (file: File): Promise<StagedIngredient> => {
      const presign = await fetch("/api/editing/requests/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          sizeBytes: file.size,
        }),
      });
      const presigned = await presign.json().catch(() => null);
      if (!presign.ok) {
        throw new Error(presigned?.error ?? "That file couldn't be uploaded.");
      }

      // The signature pins Content-Type AND Content-Length, so this PUT
      // succeeds only for exactly the file we were asked about. The browser
      // sets Content-Length itself and cannot forge it.
      const put = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": presigned.contentType },
        body: file,
      });
      if (!put.ok) {
        throw new Error("The upload didn't finish. Try again.");
      }

      return {
        storagePath: presigned.storagePath,
        filename: presigned.filename,
        kind: presigned.kind,
        sizeBytes: file.size,
      };
    },
    [],
  );

  const discardIngredients = useCallback(async (storagePaths: string[]) => {
    await fetch("/api/editing/requests/upload-url", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ storagePaths }),
    });
  }, []);

  const submit = useCallback(
    async (payload: SubmitPayload) => {
      setBusy(true);
      try {
        const res = await fetch("/api/editing/requests", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          return { ok: false, error: body?.error ?? "That request couldn't be sent." };
        }
        await load();
        return { ok: true };
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const withdraw = useCallback(
    async (id: string) => {
      setBusy(true);
      try {
        const res = await fetch(`/api/editing/requests/${id}`, { method: "DELETE" });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          return { ok: false, error: body?.error ?? "Couldn't withdraw that request." };
        }
        await load();
        return { ok: true };
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  const addToPlanner = useCallback(
    async (id: string, campaignId: string) => {
      setBusy(true);
      try {
        const res = await fetch(`/api/editing/requests/${id}/add-to-planner`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ campaignId }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          return {
            ok: false,
            error: body?.error ?? "Couldn't add that to the planner.",
          };
        }
        // A replay returns `created: false` and the SAME post id — still a
        // success, because the caller's goal is satisfied either way.
        await load();
        return { ok: true };
      } finally {
        setBusy(false);
      }
    },
    [load],
  );

  if (loadError) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-24 text-center">
        <p className="text-sm text-themed-muted">{loadError}</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <RippleLoader />
      </div>
    );
  }

  return (
    <EditRequestBoard
      gate={data.gate}
      requests={data.requests}
      campaigns={data.campaigns}
      busy={busy}
      onUploadIngredient={uploadIngredient}
      onDiscardIngredients={discardIngredients}
      onSubmit={submit}
      onWithdraw={withdraw}
      onAddToPlanner={addToPlanner}
      /* /pricing sells SUBSCRIPTIONS — it could never add credits to a creator
         who is already on PRO/MAX, which is the only creator who ever sees this
         button. Straight to the credit-pack Checkout instead. */
      onBuyCredits={async () => {
        const res = await startCreditTopup("editing");
        if (!res.ok) toast.error(res.error);
      }}
    />
  );
}
