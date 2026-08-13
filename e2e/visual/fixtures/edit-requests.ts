/**
 * Fixtures for the creator edit-request page harness.
 *
 * Plain objects typed against the REAL component's exported props, so a change
 * to the wire shape breaks `tsc` here rather than producing a screenshot of a
 * page that no longer matches production.
 */
import type {
  CampaignDto,
  CreatorRequestDto,
  EditRequestGateDto,
  StagedIngredient,
} from "@/components/editing/edit-request-dto";

const DAY = 24 * 60 * 60 * 1000;
/** Fixed epoch so screenshots are byte-stable across runs. */
const NOW = new Date("2026-07-30T09:00:00Z").getTime();
const at = (offsetDays: number) => new Date(NOW + offsetDays * DAY).toISOString();

export const FUNDED_GATE: EditRequestGateDto = {
  plan: "MAX",
  planEligible: true,
  creditMetered: true,
  balanceCredits: 46,
  requiredCredits: 4,
  accountStatus: "ACTIVE",
};

export const BROKE_GATE: EditRequestGateDto = {
  ...FUNDED_GATE,
  balanceCredits: 1,
};

/** LITE — outside the credit system entirely (Q8), not merely at zero. */
export const LITE_GATE: EditRequestGateDto = {
  plan: "LITE",
  planEligible: false,
  creditMetered: false,
  balanceCredits: 0,
  requiredCredits: 4,
  accountStatus: null,
};

export const CAMPAIGNS: CampaignDto[] = [
  { id: "c1", name: "Summer cuts", color: "#22c55e", brandId: null },
  { id: "c2", name: "Nova Athletics", color: "#6366f1", brandId: "org_brand" },
  { id: "c3", name: "Morning routine", color: "#f59e0b", brandId: null },
];

export const STAGED_INGREDIENTS: StagedIngredient[] = [
  {
    storagePath: "edit-requests/u1/a1/gym-bag-wide.mp4",
    filename: "gym-bag-wide.mp4",
    kind: "VIDEO",
    sizeBytes: 84_233_216,
  },
  {
    storagePath: "edit-requests/u1/a2/shoes-closeup.mp4",
    filename: "shoes-closeup.mp4",
    kind: "VIDEO",
    sizeBytes: 41_108_992,
  },
  {
    storagePath: "edit-requests/u1/a3/product-flatlay.png",
    filename: "product-flatlay.png",
    kind: "IMAGE",
    sizeBytes: 3_407_872,
  },
  {
    storagePath: "edit-requests/u1/a4/whoosh-transition.mp3",
    filename: "whoosh-transition.mp3",
    kind: "AUDIO",
    sizeBytes: 512_000,
  },
];

function baseRequest(over: Partial<CreatorRequestDto>): CreatorRequestDto {
  return {
    id: "r0",
    state: "AVAILABLE",
    title: null,
    caption: null,
    notes: null,
    campaignId: null,
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    assets: [],
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: at(1),
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveryNote: null,
    hasDelivery: false,
    addedScheduledPostId: null,
    reclaimCount: 0,
    createdAt: at(0),
    batchGroupId: null,
    editor: null,
    ...over,
  };
}

const twoAssets = [
  { id: "a1", kind: "VIDEO", filename: "gym-bag-wide.mp4", sizeBytes: 84_233_216 },
  { id: "a2", kind: "IMAGE", filename: "product-flatlay.png", sizeBytes: 3_407_872 },
];

/** Every lifecycle state the creator can be looking at, including Q14's two
 *  distinct timeout outcomes. */
export const ALL_STATE_REQUESTS: CreatorRequestDto[] = [
  baseRequest({
    id: "r1",
    state: "AVAILABLE",
    title: "Gym bag essentials",
    assets: twoAssets,
  }),
  baseRequest({
    id: "r2",
    state: "CLAIMED",
    title: "Morning routine b-roll",
    claimedAt: at(-0.5),
    deliveryDeadlineAt: at(2.5),
    assets: twoAssets,
    createdAt: at(-1),
  }),
  baseRequest({
    id: "r3",
    state: "DELIVERED",
    title: "Nova Athletics — 3 shoes",
    caption: "The only 3 pairs I actually train in",
    claimedAt: at(-2),
    deliveredAt: at(-0.2),
    deliveryNote: "Two versions in the folder — pick whichever hook lands.",
    hasDelivery: true,
    assets: twoAssets,
    createdAt: at(-3),
  }),
  baseRequest({
    id: "r4",
    state: "DELIVERED",
    title: "Protein shake taste test",
    hasDelivery: true,
    addedScheduledPostId: "post_9",
    deliveredAt: at(-1.1),
    assets: twoAssets,
    createdAt: at(-4),
  }),
  baseRequest({
    id: "r5",
    state: "TIMED_OUT_UNCLAIMED",
    title: "Leg day montage",
    refundedAt: at(-0.9),
    assets: twoAssets,
    createdAt: at(-5),
  }),
  baseRequest({
    id: "r6",
    state: "TIMED_OUT_UNDELIVERED",
    title: "Cold plunge routine",
    reclaimCount: 1,
    refundedAt: at(-0.4),
    assets: twoAssets,
    createdAt: at(-6),
  }),
  baseRequest({
    id: "r7",
    state: "WITHDRAWN",
    title: "Old hook test",
    refundedAt: at(-2),
    createdAt: at(-7),
  }),
];

export const REFERENCE_URL = "https://www.tiktok.com/@nova/video/7412998877";
