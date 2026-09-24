"use client";

/**
 * Visual harness for the REAL `components/editing/PostEditRequestPanel.tsx` —
 * the planner row's editing section (owner, 2026-08-08: *"editing shouldnt be
 * it's own page. this should be built into the plan post flow and also the auto
 * poster slideout when I click on a row."*).
 *
 * IMPORTED, NOT COPIED — the highest fidelity tier in e2e/visual/README.md, and
 * reachable here because the panel takes every input as a prop and owns no
 * transport (that lives in components/posts/PostEditRequestSection.tsx). There
 * is nothing to stub: no `fetch`, no session, no database.
 *
 * ⚠️ THIS REPLACES `EditRequestBoardHarness`, IT DOES NOT DROP ITS COVERAGE.
 * The standalone board it used to render is gone, but every state that harness
 * existed to photograph — short of credits, an ineligible plan with NO credit
 * figures anywhere (Q8), Q14's two distinct timeout outcomes, a delivery
 * waiting to be put on the post — is a case below, now in the surface where a
 * creator actually meets it.
 */
import { useState } from "react";
import {
  PostEditRequestPanel,
} from "@/components/editing/PostEditRequestPanel";
import type { StagedIngredient } from "@/components/editing/edit-request-dto";
import {
  ALL_STATE_REQUESTS,
  BROKE_GATE,
  FUNDED_GATE,
  LITE_GATE,
  STAGED_INGREDIENTS,
} from "@/e2e/visual/fixtures/edit-requests";

export type PostEditRequestCase =
  /** A row with no request at all — the entry point, closed. */
  | "entry"
  /** The uploader open on an empty tray. */
  | "composing"
  | "multi-composing"
  /** Reference missing: the request cannot be sent and says so first. */
  | "no-reference"
  /** Material staged, ready to send. */
  | "assembling"
  /** Q6 — the block is visible BEFORE the creator assembles anything. */
  | "insufficient-credits"
  /** Q8 — LITE: the plan note, and NOT ONE credit figure anywhere. */
  | "lite"
  /** A delivery waiting to be put on this post. */
  | "delivered"
  | "multi-delivered"
  /** Every lifecycle state, including Q14's two timeout outcomes. */
  | "statuses";

const POST_ID = "post_1";

export function PostEditRequestPanelHarness({
  kase,
}: {
  kase: PostEditRequestCase;
}) {
  // The tray is REAL state driven by the panel's own callbacks, so a
  // screenshot is evidence about the interaction rather than about a fixture.
  const [assets, setAssets] = useState<StagedIngredient[]>(
    kase === "assembling" ? STAGED_INGREDIENTS : [],
  );
  // ⚠️ TRUE, matching the real `PostEditRequestSection` (owner, 2026-08-08:
  // "auto editing is human editing"). In this surface the creator arrives by
  // pressing "Send this to an editor", so the opt-in already happened and the
  // uploader must be live; a harness starting it false would photograph a
  // disabled dropzone on every case and call it the design.
  const [autoEdit, setAutoEdit] = useState(true);
  const [notes, setNotes] = useState("");
  const [videoCount, setVideoCount] = useState(kase === "multi-composing" ? 3 : 1);

  const common = {
    postId: POST_ID,
    campaignId: "c2",
    postHasVideo: false,
    assets,
    autoEdit,
    videoCount,
    onVideoCountChange: setVideoCount,
    notes,
    uploading: false,
    submitting: false,
    error: null,
    onPickFiles: () => {},
    onRemoveAsset: (storagePath: string) =>
      setAssets((prev) => prev.filter((a) => a.storagePath !== storagePath)),
    onToggleAutoEdit: setAutoEdit,
    onNotesChange: setNotes,
    onSubmit: () => {},
    onWithdraw: () => {},
    onAddDelivery: () => {},
    onBuyCredits: () => {},
  };

  if (kase === "statuses") {
    return (
      <div className="mx-auto max-w-xl space-y-6 p-6">
        {ALL_STATE_REQUESTS.map((r) => (
          <PostEditRequestPanel
            key={r.id}
            {...common}
            gate={FUNDED_GATE}
            request={r}
            hasReferenceVideo
          />
        ))}
      </div>
    );
  }

  const single = (
    <div className="mx-auto max-w-xl p-6">
      {(() => {
        switch (kase) {
          case "composing":
          case "multi-composing":
            return (
              <PostEditRequestPanel
                {...common}
                gate={FUNDED_GATE}
                request={null}
                hasReferenceVideo
                initialComposerOpen
              />
            );
          case "no-reference":
            return (
              <PostEditRequestPanel
                {...common}
                gate={FUNDED_GATE}
                request={null}
                hasReferenceVideo={false}
                initialComposerOpen
              />
            );
          case "assembling":
            return (
              <PostEditRequestPanel
                {...common}
                gate={FUNDED_GATE}
                request={null}
                hasReferenceVideo
                initialComposerOpen
              />
            );
          case "insufficient-credits":
            return (
              <PostEditRequestPanel
                {...common}
                gate={BROKE_GATE}
                request={null}
                hasReferenceVideo
                initialComposerOpen
              />
            );
          case "lite":
            return (
              <PostEditRequestPanel
                {...common}
                gate={LITE_GATE}
                request={null}
                hasReferenceVideo
              />
            );
          case "delivered":
            return (
              <PostEditRequestPanel
                {...common}
                gate={FUNDED_GATE}
                request={ALL_STATE_REQUESTS[2]!}
                hasReferenceVideo
              />
            );
          case "multi-delivered":
            return <PostEditRequestPanel {...common} gate={FUNDED_GATE} request={{ ...ALL_STATE_REQUESTS[2]!, videoCount: 3, deliveries: [
              { index: 0, assetPath: "edit-deliveries/first.mp4", addedScheduledPostId: POST_ID },
              { index: 1, assetPath: "edit-deliveries/second.mp4", addedScheduledPostId: null },
              { index: 2, assetPath: "edit-deliveries/third.mp4", addedScheduledPostId: null },
            ] }} hasReferenceVideo />;
          case "entry":
          default:
            return (
              <PostEditRequestPanel
                {...common}
                gate={FUNDED_GATE}
                request={null}
                hasReferenceVideo
              />
            );
        }
      })()}
    </div>
  );

  return single;
}
