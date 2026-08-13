/**
 * Fixtures for the `/auto-edit` deliveries page harness.
 *
 * Reuses `FUNDED_GATE` / `LITE_GATE` / `CAMPAIGNS` from
 * e2e/visual/fixtures/edit-requests.ts (the SAME gate and campaign shapes the
 * planner slideout's harness already photographs) rather than a second copy.
 */
import type { CreatorRequestDto } from "@/components/editing/edit-request-dto";
import { CAMPAIGNS } from "@/e2e/visual/fixtures/edit-requests";

export { FUNDED_GATE, LITE_GATE, CAMPAIGNS } from "@/e2e/visual/fixtures/edit-requests";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-08-12T09:00:00Z").getTime();
const at = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString();

function delivery(over: Partial<CreatorRequestDto> & { id: string }): CreatorRequestDto {
  return {
    state: "DELIVERED",
    title: null,
    caption: null,
    notes: null,
    campaignId: CAMPAIGNS[0]!.id,
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    assets: [
      { id: "a1", kind: "VIDEO", filename: "gym-bag-wide.mp4", sizeBytes: 84_233_216 },
    ],
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: at(-3),
    deliveryDeadlineAt: null,
    claimedAt: at(-2),
    deliveredAt: at(-1),
    deliveryNote: "Cut to the hook first, trimmed the dead air in the middle.",
    hasDelivery: true,
    addedScheduledPostId: null,
    reclaimCount: 0,
    createdAt: at(-4),
    batchGroupId: null,
    editor: { id: "e1", name: "Jordan the editor" },
    ...over,
  };
}

/** Two real batch folders + a Singles bucket + one still-in-progress request
 *  ("requested but not yet delivered") — every state the deliveries library
 *  has to render deliberately. */
export const DELIVERIES_REQUESTS: CreatorRequestDto[] = [
  // ── Batch of 3: "Gym bag restock" ──────────────────────────────────────
  delivery({
    id: "batch-a-1",
    batchGroupId: "batch-a",
    title: "Gym bag essentials",
    createdAt: at(-4),
    deliveredAt: at(-1),
  }),
  delivery({
    id: "batch-a-2",
    batchGroupId: "batch-a",
    title: "Shoe closeup",
    createdAt: at(-4),
    deliveredAt: at(-1),
    addedScheduledPostId: "post_added_1",
    editor: { id: "e1", name: "Jordan the editor" },
  }),
  {
    ...delivery({ id: "batch-a-3", batchGroupId: "batch-a", title: "Product flatlay" }),
    // The deliberate "requested but not yet delivered" state, inside a batch.
    state: "CLAIMED",
    hasDelivery: false,
    deliveredAt: null,
    deliveryDeadlineAt: at(2),
    deliveryNote: null,
    editor: null,
  },

  // ── Batch of 2: "Morning routine" ──────────────────────────────────────
  delivery({
    id: "batch-b-1",
    batchGroupId: "batch-b",
    title: "Morning routine part 1",
    createdAt: at(-8),
    deliveredAt: at(-6),
    editor: { id: "e2", name: "Sam the editor" },
  }),
  delivery({
    id: "batch-b-2",
    batchGroupId: "batch-b",
    title: "Morning routine part 2",
    createdAt: at(-8),
    deliveredAt: at(-6),
    editor: { id: "e2", name: "Sam the editor" },
  }),

  // ── Singles: sent one at a time, from the composer / the slideout ─────
  delivery({
    id: "single-1",
    batchGroupId: null,
    title: "Solo delivered cut",
    createdAt: at(-1),
    deliveredAt: at(0),
  }),
  {
    ...delivery({ id: "single-2", batchGroupId: null, title: "Waiting on an editor" }),
    state: "AVAILABLE",
    hasDelivery: false,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    editor: null,
    createdAt: at(0),
  },
];
