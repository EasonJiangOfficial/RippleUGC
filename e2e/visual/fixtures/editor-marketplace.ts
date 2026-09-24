/**
 * Fixtures for the EDITOR marketplace harness (owner spec Q12.2 / Q12.4 / Q14).
 *
 * Typed against the REAL component's exported props, so a change to the wire
 * shape breaks `tsc` here rather than producing a screenshot of a page that no
 * longer matches production.
 *
 * The clock is FIXED. Every deadline is expressed relative to `NOW`, and the
 * harness passes the same `NOW` into the board — so "6h left to claim" is
 * byte-stable across runs instead of drifting with wall-clock time and making
 * every re-capture a diff.
 */
import type {
  EditorCapacityDto,
  EditorMarketplaceQueueDto,
  EditorRequestDto,
  EditorScopeDto,
} from "@/components/editor/EditorMarketplaceBoard";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Fixed epoch so screenshots are byte-stable across runs. */
export const NOW = new Date("2026-07-31T09:00:00Z");
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

export const GLOBAL_SCOPE: EditorScopeDto = {
  globalScope: true,
  active: true,
  actingBrandId: "org_platform",
};

export const BRAND_SCOPE: EditorScopeDto = {
  globalScope: false,
  active: true,
  actingBrandId: "org_nova",
};

/** Q15 — a team seat with no admin grant. Reaches nothing, and is told why. */
export const INACTIVE_SCOPE: EditorScopeDto = {
  globalScope: false,
  active: false,
  actingBrandId: "org_nova",
};

/**
 * The 6-job cap, with headroom. Matches the two `MY_CLAIMED` rows below, but
 * is stated INDEPENDENTLY on purpose: the server counts every CLAIMED row with
 * the editor's id on it, while `claimed` here is a scope-filtered page, so the
 * fixture must be able to express the two disagreeing.
 */
export const HEADROOM_CAPACITY: EditorCapacityDto = {
  activeClaims: 2,
  maxActiveClaims: 6,
  atCapacity: false,
};

/**
 * ⚠️ AT THE LIMIT. The state every Accept control is disabled in and the
 * capacity strip turns warn-toned — owner, 2026-08-08: *"editors cant have more
 * than 6 jobs active in their queue."* A screenshot of this is the evidence
 * that a capped editor is TOLD rather than merely refused.
 */
export const AT_CAPACITY: EditorCapacityDto = {
  activeClaims: 6,
  maxActiveClaims: 6,
  atCapacity: true,
};

export const EMPTY_CAPACITY: EditorCapacityDto = {
  activeClaims: 0,
  maxActiveClaims: 6,
  atCapacity: false,
};

function base(over: Partial<EditorRequestDto>): EditorRequestDto {
  return {
    id: "r0",
    creatorUserId: "u_creator",
    creatorName: "Nova Fitness",
    brandId: "org_nova",
    title: null,
    caption: null,
    notes: null,
    // ⚠️ AN OPAQUE ROW ID, exactly as production sends it. It is NOT a URL and
    // it is NOT renderable — the board must resolve it into a thumbnail + a
    // title through the snapshot below and must never print it. The fixture
    // used to hold a tidy TikTok permalink, which quietly hid the defect the
    // owner actually hit ("Reference: f06qrxz7qjahi990i9bp70ks"): with a URL in
    // this field the old card rendered a "Reference video" hyperlink instead of
    // the raw id, so no screenshot ever showed the broken state.
    referenceVideoId: "f06qrxz7qjahi990i9bp70ks",
    referenceVideoType: "TREND_VIDEO",
    referenceVideoSnapshot: {
      title: "POV: the gym bag that actually fits everything",
      thumbnailUrl: "https://cdn.example.com/ref/nova-gym-bag.jpg",
      videoUrl: null,
      postUrl: "https://www.tiktok.com/@nova/video/7412998877",
      platform: "TIKTOK",
      createdAt: "2026-07-30T09:00:00.000Z",
    },
    assetCount: 0,
    status: "AVAILABLE",
    cancelReason: null,
    cancelledAt: null,
    claimedAt: null,
    claimDeadlineAt: at(20 * HOUR),
    deliveryDeadlineAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    mine: false,
    reclaimCount: 0,
    createdAt: at(-4 * HOUR),
    // Most requests have NO planner row (the standalone-board flow mints one
    // later), so the default is the honest one: not scheduled. Rows that
    // exercise the scheduled-time copy set it explicitly.
    scheduledAt: null,
    ...over,
  };
}

export const OPEN_JOBS: EditorRequestDto[] = [
  base({
    id: "r1",
    title: "Gym bag essentials",
    notes:
      "Punchy first 2 seconds please — the hook is the bag reveal. Keep the captions in the same font as the reference.",
    assetCount: 4,
    claimDeadlineAt: at(19 * HOUR),
  }),
  base({
    id: "r2",
    title: "Morning routine b-roll",
    creatorName: "Ilya K.",
    assetCount: 2,
    // 1h–4h ⇒ the WARN band: the countdown steps up from micro-mono to
    // semibold body copy in the warn token, and the card takes a warn inset
    // edge. A pool with an expiring job in it is the state Q16 says to watch,
    // so it has to be legible at a glance — see `urgencyOf`.
    claimDeadlineAt: at(3 * HOUR),
    createdAt: at(-21 * HOUR),
    // Owner, 2026-08-08 — the creator's post time on an UNCLAIMED job, so an
    // editor can judge before spending one of their six slots.
    scheduledAt: at(10 * HOUR),
  }),
  base({
    id: "r3",
    title: "Cold plunge routine",
    creatorName: "Marta Reyes",
    assetCount: 6,
    // ⚠️ THE UNPLAYABLE DEGRADE. `lib/editor/batch-edit-assign.ts` writes a
    // bare URL into `referenceVideoId` with `referenceVideoType: null` and NO
    // snapshot — there is no backing model, so nothing can be played inline and
    // no thumbnail exists. The slide-out must say which, and offer the
    // original, rather than opening a dead player.
    referenceVideoId: "https://www.instagram.com/reel/C8xQwErtYuI/",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    // Q14 — this one has already been abandoned once and re-offered.
    reclaimCount: 1,
    claimDeadlineAt: at(23 * HOUR),
    createdAt: at(-3 * DAY),
  }),
];

export const MY_CLAIMED: EditorRequestDto[] = [
  base({
    id: "r4",
    title: "Nova Athletics — 3 shoes",
    caption: "The only 3 pairs I actually train in",
    status: "CLAIMED",
    mine: true,
    assetCount: 5,
    claimedAt: at(-6 * HOUR),
    deliveryDeadlineAt: at(66 * HOUR),
    // ⚠️ THE DIVERGENCE CASE, and the reason this fixture exists: the creator
    // wants it live in 8h but the 72h SLA does not expire for another 66h. The
    // SCHEDULED time is the binding one, and the row has to say so — an SLA that
    // runs past the post time invites a delivery at hour 71 the creator cannot
    // use on the day they planned.
    scheduledAt: at(8 * HOUR),
  }),
  base({
    id: "r5",
    title: "Protein shake taste test",
    creatorName: "Ilya K.",
    status: "CLAIMED",
    mine: true,
    assetCount: 3,
    claimedAt: at(-71 * HOUR),
    // Past due: this is about to return to the pool.
    deliveryDeadlineAt: at(-1 * HOUR),
    // The post time has ALSO passed. Copy must say "held, re-time it", never
    // "expired" — the edit gates hold the post rather than publishing late, so
    // this job is still worth finishing.
    scheduledAt: at(-5 * HOUR),
  }),
];

export const MY_DELIVERED: EditorRequestDto[] = [
  base({
    id: "r6",
    title: "Leg day montage",
    status: "DELIVERED",
    mine: true,
    hasDelivery: true,
    assetCount: 4,
    claimedAt: at(-2 * DAY),
    deliveredAt: at(-1 * DAY),
    deliveryNote: "Two versions in the folder — pick whichever hook lands.",
  }),
];

/**
 * Q14's TWO OUTCOMES, side by side. This pairing is the point of the fixture:
 * a screenshot with both rows in it is the evidence that they do not render as
 * the same grey "cancelled" row.
 */
export const LAPSED: EditorRequestDto[] = [
  base({
    id: "r7",
    title: "Hook test — sauna",
    status: "CANCELLED",
    cancelReason: "CLAIM_TIMEOUT",
    cancelledAt: at(-8 * HOUR),
    assetCount: 2,
    createdAt: at(-32 * HOUR),
  }),
  base({
    id: "r8",
    title: "Creatine explainer",
    creatorName: "Marta Reyes",
    status: "CANCELLED",
    cancelReason: "DELIVERY_TIMEOUT",
    cancelledAt: at(-2 * DAY),
    // NOT this editor's claim — third-person copy.
    mine: false,
    reclaimCount: 1,
    assetCount: 3,
    createdAt: at(-6 * DAY),
  }),
  base({
    id: "r9",
    title: "Rest day vlog",
    status: "CANCELLED",
    cancelReason: "DELIVERY_TIMEOUT",
    cancelledAt: at(-3 * DAY),
    // THIS editor's claim — second-person copy, and an explicit marker.
    mine: true,
    reclaimCount: 1,
    assetCount: 1,
    createdAt: at(-7 * DAY),
  }),
];

export const EMPTY_QUEUE: EditorMarketplaceQueueDto = {
  available: [],
  claimed: [],
  delivered: [],
  lapsed: [],
  scope: GLOBAL_SCOPE,
  capacity: EMPTY_CAPACITY,
};

export const POPULATED_QUEUE: EditorMarketplaceQueueDto = {
  available: OPEN_JOBS,
  claimed: MY_CLAIMED,
  delivered: MY_DELIVERED,
  lapsed: LAPSED,
  scope: GLOBAL_SCOPE,
  capacity: HEADROOM_CAPACITY,
};

/**
 * ⚠️ THE SAME POOL, SEEN BY AN EDITOR AT THE LIMIT. Identical rows, every
 * Accept disabled, the strip warn-toned. Pairing it with `POPULATED_QUEUE` is
 * the point: the difference between the two screenshots is the entire cap
 * feature, and nothing else on the page moves.
 */
export const AT_CAPACITY_QUEUE: EditorMarketplaceQueueDto = {
  available: OPEN_JOBS,
  claimed: MY_CLAIMED,
  delivered: MY_DELIVERED,
  lapsed: LAPSED,
  scope: GLOBAL_SCOPE,
  capacity: AT_CAPACITY,
};

/** One claimed job and nothing else — the "I took a job" state on its own. */
export const CLAIMED_ONLY_QUEUE: EditorMarketplaceQueueDto = {
  available: [],
  claimed: [MY_CLAIMED[0]],
  delivered: [],
  lapsed: [],
  scope: BRAND_SCOPE,
  // ⚠️ 3, not 1. The `claimed` bucket is SCOPE-FILTERED; the cap counts every
  // CLAIMED row with this editor's id on it, in scope or out of it. The fixture
  // states them independently precisely so a future refactor cannot quietly
  // replace the server count with `claimed.length` and stay green.
  capacity: { activeClaims: 3, maxActiveClaims: 6, atCapacity: false },
};

/** A finished job — the state right after a successful delivery. */
export const DELIVERED_ONLY_QUEUE: EditorMarketplaceQueueDto = {
  available: [],
  claimed: [],
  delivered: MY_DELIVERED,
  lapsed: [],
  scope: BRAND_SCOPE,
  // A DELIVERED job occupies NO slot — the editor is finished and the row is
  // waiting on the creator. See lib/editor/capacity.ts.
  capacity: EMPTY_CAPACITY,
};

/** Q14 on its own, so the two outcomes are the ONLY thing in frame. */
export const LAPSED_ONLY_QUEUE: EditorMarketplaceQueueDto = {
  available: [],
  claimed: [],
  delivered: [],
  lapsed: LAPSED,
  scope: GLOBAL_SCOPE,
  capacity: EMPTY_CAPACITY,
};

/** Q15 — no admin grant. */
export const INACTIVE_QUEUE: EditorMarketplaceQueueDto = {
  available: [],
  claimed: [],
  delivered: [],
  lapsed: [],
  scope: INACTIVE_SCOPE,
  capacity: EMPTY_CAPACITY,
};
