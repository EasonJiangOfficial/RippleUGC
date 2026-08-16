/**
 * Fixture rows for the admin per-user costs table harness
 * (`/review/harness/admin-costs-sorting`). Plain objects shaped like the
 * `GET /api/admin/costs/per-user` response rows — never a live query.
 *
 * Chosen to exercise the ordering and grouping that matter, so the screenshots
 * prove something: several creators per community AND per brand, creators in
 * both, an UNAFFILIATED creator and a NEVER-ACTIVE creator (both must sink to
 * the bottom on every sort — NULLS LAST), a creator on two communities (the
 * "+1" tail), an UNAVAILABLE storage snapshot (unknown, not zero), and a
 * spread of cost/MRR/margin including two loss-making rows.
 */
import type { SortableCostRow } from "@/lib/admin/costs-per-user-sort";

interface FixtureRow extends SortableCostRow {
  communities: string[];
  brands: string[];
  mrrBasis: "subscription" | "trial" | "granted" | "none";
  posts: { qty: number; quality: string };
  storage: { bytes: string; quality: string };
  usage: Array<{
    provider: string;
    operation: string;
    model: string;
    unit: string;
    quantity: string;
    quality: string;
  }>;
}

const usage = (
  provider: string,
  operation: string,
  model: string,
  unit: string,
  quantity: string,
  quality = "metered",
) => ({ provider, operation, model, unit, quantity, quality });

export const COSTS_PER_USER_FIXTURE_ROWS: FixtureRow[] = [
  {
    userId: "u-01",
    name: "Amara Osei",
    email: "amara@example.com",
    currentTier: "MAX",
    communities: ["Creator Collective"],
    brands: ["Lumen Skincare"],
    mrrBasis: "subscription",
    posts: { qty: 42, quality: "derived-retained-data" },
    storage: { bytes: "18400000000", quality: "snapshot-estimate" },
    usage: [usage("openai", "chat", "gpt-4o-mini", "input_token", "812400")],
    usageCostCents: 610,
    estCostCents: 1240,
    currentMrrCents: 9900,
    marginCents: 8660,
    lastActiveAt: "2026-08-14T09:12:00.000Z",
  },
  {
    userId: "u-02",
    name: "Ben Halvorsen",
    email: "ben@example.com",
    currentTier: "PRO",
    communities: ["Creator Collective"],
    brands: [],
    mrrBasis: "subscription",
    posts: { qty: 17, quality: "derived-retained-data" },
    storage: { bytes: "4100000000", quality: "snapshot-estimate" },
    usage: [usage("groq", "chat", "llama-3.3-70b", "input_token", "220100", "metered-estimate")],
    usageCostCents: 88,
    estCostCents: 402,
    currentMrrCents: 6900,
    marginCents: 6498,
    lastActiveAt: "2026-08-13T18:44:00.000Z",
  },
  {
    userId: "u-03",
    name: "Chidi Nwosu",
    email: "chidi@example.com",
    currentTier: "MAX",
    communities: ["Apex Creators", "Creator Collective"],
    brands: ["Lumen Skincare"],
    mrrBasis: "subscription",
    posts: { qty: 63, quality: "derived-retained-data" },
    storage: { bytes: "51900000000", quality: "snapshot-estimate" },
    usage: [
      usage("openai", "chat", "gpt-4o", "input_token", "1904300"),
      usage("elevenlabs", "tts", "eleven_turbo_v2", "character", "88200"),
    ],
    usageCostCents: 2140,
    estCostCents: 3980,
    currentMrrCents: 9900,
    marginCents: 5920,
    lastActiveAt: "2026-08-15T07:02:00.000Z",
  },
  {
    userId: "u-04",
    name: "Dita Kovács",
    email: "dita@example.com",
    currentTier: "MAX",
    communities: ["Apex Creators"],
    brands: [],
    mrrBasis: "trial",
    posts: { qty: 8, quality: "derived-retained-data" },
    storage: { bytes: "2200000000", quality: "snapshot-estimate" },
    usage: [usage("openai", "chat", "gpt-4o-mini", "input_token", "140900")],
    usageCostCents: 44,
    estCostCents: 288,
    currentMrrCents: 0,
    marginCents: -288,
    lastActiveAt: "2026-08-12T11:30:00.000Z",
  },
  {
    userId: "u-05",
    name: "Elif Demir",
    email: "elif@example.com",
    currentTier: "PRO",
    communities: ["Apex Creators"],
    brands: ["Northside Studio"],
    mrrBasis: "subscription",
    posts: { qty: 29, quality: "derived-retained-data" },
    storage: { bytes: "9700000000", quality: "snapshot-estimate" },
    usage: [usage("openai", "transcribe", "whisper-1", "second", "14200")],
    usageCostCents: 852,
    estCostCents: 1610,
    currentMrrCents: 6900,
    marginCents: 5290,
    lastActiveAt: "2026-08-15T05:51:00.000Z",
  },
  {
    userId: "u-06",
    name: "Farid Haddad",
    email: "farid@example.com",
    currentTier: "PRO",
    communities: [],
    brands: ["Northside Studio"],
    mrrBasis: "subscription",
    posts: { qty: 11, quality: "derived-retained-data" },
    storage: { bytes: "1300000000", quality: "snapshot-estimate" },
    usage: [],
    usageCostCents: 0,
    estCostCents: 96,
    currentMrrCents: 6900,
    marginCents: 6804,
    lastActiveAt: "2026-08-09T14:05:00.000Z",
  },
  {
    userId: "u-07",
    name: "Gwen Ashby",
    email: "gwen@example.com",
    currentTier: "ULTRA",
    communities: ["Creator Collective"],
    brands: ["Northside Studio"],
    mrrBasis: "granted",
    posts: { qty: 74, quality: "derived-retained-data" },
    storage: { bytes: "88300000000", quality: "snapshot-estimate" },
    usage: [usage("openai", "chat", "gpt-4o", "input_token", "3120800")],
    usageCostCents: 3410,
    estCostCents: 6120,
    currentMrrCents: 0,
    marginCents: -6120,
    lastActiveAt: "2026-08-15T08:20:00.000Z",
  },
  {
    userId: "u-08",
    name: "Hana Sato",
    email: "hana@example.com",
    currentTier: "FREE",
    communities: ["Apex Creators"],
    brands: [],
    mrrBasis: "none",
    posts: { qty: 3, quality: "derived-retained-data" },
    // Unknown, NOT zero — a past-month snapshot has no storage source.
    storage: { bytes: "0", quality: "unavailable" },
    usage: [usage("groq", "chat", "llama-3.3-70b", "input_token", "9100", "metered-estimate")],
    usageCostCents: 4,
    estCostCents: 4,
    currentMrrCents: 0,
    marginCents: -4,
    lastActiveAt: "2026-07-28T10:00:00.000Z",
  },
  {
    userId: "u-09",
    name: "Ivo Petrov",
    email: "ivo@example.com",
    currentTier: "PRO",
    // No roster at all — must sink to the bottom of the community AND brand
    // sorts, in both directions.
    communities: [],
    brands: [],
    mrrBasis: "subscription",
    posts: { qty: 21, quality: "derived-retained-data" },
    storage: { bytes: "6400000000", quality: "snapshot-estimate" },
    usage: [usage("openai", "chat", "gpt-4o-mini", "input_token", "402700")],
    usageCostCents: 126,
    estCostCents: 744,
    currentMrrCents: 6900,
    marginCents: 6156,
    lastActiveAt: "2026-08-11T16:18:00.000Z",
  },
  {
    userId: "u-10",
    name: null,
    email: "jo@example.com",
    currentTier: "FREE",
    communities: [],
    brands: [],
    mrrBasis: "none",
    posts: { qty: 1, quality: "derived-retained-data" },
    storage: { bytes: "240000000", quality: "snapshot-estimate" },
    usage: [],
    usageCostCents: 0,
    estCostCents: 0,
    currentMrrCents: 0,
    marginCents: 0,
    // Never active — must sink to the bottom of the last-active sort, both ways.
    lastActiveAt: null,
  },
];
