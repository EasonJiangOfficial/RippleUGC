"use client";

/**
 * Visual harness: the REAL `InspirationPickerPanel` with its paste row, in the
 * two modes every attach surface mounts it in.
 *
 *   ?mode=pick    pick-only, `postId={null}`: the /editing single and Several
 *                 mounts and the composer's batch rail. A pasted link closes
 *                 the picker with a `from-url` PendingReference; "Send" then
 *                 runs the REAL `replayReferenceBeforeHandOff` (the single
 *                 path's `beforeHandOff`) and, only if it lands, the hand-off
 *                 PATCH, so the network log shows the order.
 *   ?mode=attach  attach mode on a post (planner slide-out, composer single).
 *   ?deal=set     a UGC deal is passed (default tab "This UGC deal").
 *   ?deal=none    a deal-scoped surface with no deal picked yet (the notice).
 *   ?deal=off     a surface with no deal tabs (plain All | Trending).
 *
 * No fetch stub lives here: the capture script fulfils every /api/ request at
 * the network layer, so nothing reaches a database, S3 or a scraper.
 */
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import {
  InspirationPickerPanel,
  type PendingReference,
} from "@/components/posts/InspirationPickerPanel";
import { replayReferenceBeforeHandOff } from "@/components/creator-editing/EditingQueueView";

const POST_ID = "harness-paste-post";

export function Harness({
  mode,
  deal,
}: {
  readonly mode: "pick" | "attach";
  readonly deal: "set" | "none" | "off";
}) {
  const [open, setOpen] = useState(true);
  const [reference, setReference] = useState<PendingReference | null>(null);
  const [attachedTitle, setAttachedTitle] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<string | null>(null);

  const send = async () => {
    const refused = await replayReferenceBeforeHandOff(reference, POST_ID, null);
    if (refused) {
      setSendResult(refused);
      return;
    }
    const res = await fetch(`/api/posts/${POST_ID}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ footageAction: "HAND_OFF" }),
    });
    setSendResult(res.ok ? "Sent" : `Hand-off ${res.status}`);
  };

  return (
    <ToastProvider>
      <div className="min-h-screen surface-page p-4 sm:p-8">
        <div className="max-w-md space-y-3">
          <button
            type="button"
            onClick={() => setOpen(true)}
            data-testid="harness-open-picker"
            className="w-full truncate rounded-md border border-dashed border-themed px-2.5 py-1.5 text-left text-caption text-themed-muted"
          >
            {reference
              ? reference.snapshot.title?.trim() || "Reference added"
              : attachedTitle ?? "Choose a reference video"}
          </button>
          {mode === "pick" ? (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!reference}
              data-testid="harness-send"
              className="rounded-md border border-themed px-3 py-1.5 text-caption text-themed disabled:opacity-50"
            >
              Send
            </button>
          ) : null}
          {sendResult ? (
            <p data-testid="harness-send-result" className="text-caption text-themed">
              {sendResult}
            </p>
          ) : null}
        </div>
        <InspirationPickerPanel
          postId={mode === "attach" ? POST_ID : null}
          open={open}
          onClose={() => setOpen(false)}
          onPicked={(update) => {
            setAttachedTitle(update.snapshot.title ?? "Reference added");
            setOpen(false);
          }}
          onPickOnly={
            mode === "pick"
              ? (picked) => {
                  setReference(picked);
                  setOpen(false);
                }
              : undefined
          }
          campaignId={deal === "set" ? "camp-1" : null}
          campaignScoped={deal !== "off"}
        />
      </div>
    </ToastProvider>
  );
}
