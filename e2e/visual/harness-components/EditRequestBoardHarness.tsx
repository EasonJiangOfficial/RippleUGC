"use client";

/**
 * Visual harness for the REAL `components/editing/EditRequestBoard.tsx`.
 *
 * IMPORTED, NOT COPIED — the highest fidelity tier in e2e/visual/README.md, and
 * reachable here because the board takes every input as a prop and owns no
 * transport. There is nothing to stub: no `fetch`, no session, no database.
 * That is precisely why the board was built props-first.
 *
 * The `upload` case drives the REAL upload handler with an injected resolver,
 * so the staged-file tray is produced by the component's own state machine
 * rather than hand-fed — the screenshot is evidence about the interaction, not
 * about a fixture.
 */
import {
  EditRequestBoard,
  type StagedIngredient,
} from "@/components/editing/EditRequestBoard";
import {
  ALL_STATE_REQUESTS,
  BROKE_GATE,
  CAMPAIGNS,
  FUNDED_GATE,
  LITE_GATE,
  REFERENCE_URL,
  STAGED_INGREDIENTS,
} from "@/e2e/visual/fixtures/edit-requests";

export type EditRequestCase =
  /** Nothing sent yet, nothing assembled — the true first-visit state. */
  | "empty"
  /** A reference is attached and ingredients are staged. */
  | "assembling"
  /** Reference missing: steps 2 and 3 are inert and the hint is showing. */
  | "no-reference"
  /** Q6 — the buy-top-ups upsell REPLACES the composer. */
  | "insufficient-credits"
  /** Q8 — LITE: plan gate, and NOT ONE credit figure anywhere. */
  | "lite"
  /** Every lifecycle state, including Q14's two timeout outcomes. */
  | "statuses";

const noop = async () => {};

export function EditRequestBoardHarness({ kase }: { kase: EditRequestCase }) {
  const uploadIngredient = async (file: File): Promise<StagedIngredient> => ({
    storagePath: `edit-requests/u1/live/${file.name}`,
    filename: file.name,
    kind: file.type.startsWith("audio")
      ? "AUDIO"
      : file.type.startsWith("image")
        ? "IMAGE"
        : "VIDEO",
    sizeBytes: file.size,
  });

  const common = {
    campaigns: CAMPAIGNS,
    onUploadIngredient: uploadIngredient,
    onDiscardIngredients: noop,
    onSubmit: async () => ({ ok: true }),
    onWithdraw: async () => ({ ok: true }),
    onAddToPlanner: async () => ({ ok: true }),
    onBuyCredits: () => {},
  };

  switch (kase) {
    case "assembling":
      return (
        <EditRequestBoard
          {...common}
          gate={FUNDED_GATE}
          requests={ALL_STATE_REQUESTS.slice(0, 2)}
          initialReferenceVideoId={REFERENCE_URL}
          initialIngredients={STAGED_INGREDIENTS}
        />
      );
    case "no-reference":
      return (
        <EditRequestBoard {...common} gate={FUNDED_GATE} requests={[]} />
      );
    case "insufficient-credits":
      return (
        <EditRequestBoard
          {...common}
          gate={BROKE_GATE}
          requests={ALL_STATE_REQUESTS.slice(4, 6)}
        />
      );
    case "lite":
      return (
        <EditRequestBoard {...common} gate={LITE_GATE} requests={[]} />
      );
    case "statuses":
      return (
        <EditRequestBoard
          {...common}
          gate={FUNDED_GATE}
          requests={ALL_STATE_REQUESTS}
          initialReferenceVideoId={REFERENCE_URL}
        />
      );
    case "empty":
    default:
      return <EditRequestBoard {...common} gate={FUNDED_GATE} requests={[]} />;
  }
}
