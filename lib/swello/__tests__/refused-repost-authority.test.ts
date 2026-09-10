import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { ReplacementJournal, type JournalRow } from "./replacement-journal";
/**
 * ⛳ THE CONSEQUENCE OF `REFUSED` THAT NOBODY HAD STATED: IT AUTHORIZES A FRESH
 * POST OF THE SAME VIDEO.
 *
 * `REFUSED` is in `SWELLO_TERMINAL_OPERATION_STATES`, so in
 * `prepareSwelloOperationInTx` a REFUSED schedule is neither `pending` (which
 * would block the mint) nor `accepted` (which would demand a single-use
 * replacement grant). A later revision of the same post therefore mints a new
 * SCHEDULE and goes out — with no cancellation, no readback and no grant.
 *
 * THE RULING, DECIDED HERE AND PINNED BOTH WAYS: yes, a REFUSED operation may
 * be re-POSTed, and it MUST be, or a body the client will reject forever leaves
 * the creator charged and the post permanently un-replaceable. That is safe for
 * exactly one reason: every member of `SWELLO_ATTEMPT_REFUSAL_CODES` means the
 * request provably never left this process, so there is nothing remote to
 * double. The re-POST authority therefore rests entirely on the evidence — and
 * the journal used to accept `REFUSED` with NO evidence at all, which would
 * grant the same authority while proving nothing. It no longer does.
 *
 * Pre-fix: the "names its evidence" case below passes an unnamed REFUSED
 * straight through. The `prepareSwelloOperationInTx` cases below are
 * CHARACTERIZATION of the consequence being ratified — they pass against the
 * pre-fix file too, on purpose: they are what makes the ruling visible and what
 * will fail if someone later widens REFUSED without widening its evidence.
 */
const f = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.transaction } }));
import { prepareSwelloOperationInTx, recordSwelloAttempt, SwelloJournalRefusal, SWELLO_ATTEMPT_REFUSAL_CODES, SWELLO_TERMINAL_OPERATION_STATES } from "../operation-journal";

const now = new Date("2026-09-10T12:00:00Z");
const attempting = { id: "op", action: "SCHEDULE", state: "ATTEMPTING", attemptToken: "lease", firstAttemptAt: new Date(+now - 1_000), remoteContentId: null, remotePostId: null, remoteScheduledFor: null, receiptObservedAt: null, receiptConfirmedAt: null };

describe("REFUSED must name its evidence, because REFUSED is re-POST authority", () => {
  const update = vi.fn(async () => attempting);
  beforeEach(() => {
    vi.clearAllMocks();
    f.transaction.mockImplementation(fn => fn({ $queryRaw: vi.fn(), swelloOperation: { findUniqueOrThrow: vi.fn(async () => attempting), update } }));
  });

  it("refuses an unnamed REFUSED before it opens a transaction", async () => {
    await expect(recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "REFUSED" }, now)).rejects.toBeInstanceOf(SwelloJournalRefusal);
    expect(f.transaction).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it.each([...SWELLO_ATTEMPT_REFUSAL_CODES])("accepts a REFUSED that names %s", async refusalCode => {
    await recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "REFUSED", refusalCode }, now);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: "REFUSED", refusalCode }) }));
  });

  it("keeps every other outcome free of a refusal code", async () => {
    await recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "UNKNOWN" }, now);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: "UNKNOWN" }) }));
    await expect(recordSwelloAttempt({ operationId: "op", attemptToken: "lease", outcome: "UNKNOWN", refusalCode: "REFUSED_BEFORE_SEND" }, now)).rejects.toBeInstanceOf(SwelloJournalRefusal);
  });
});

describe("what a REFUSED row lets the journal mint next", () => {
  const USER = "creator", CAMPAIGN = "camp", POST = "post", MAPPING = "mapping", ACCOUNT = 287;
  const body = { accounts: [ACCOUNT], caption: "caption", scheduled_for: "2026-09-20T10:00:00.000Z", video_url: "https://media.example.invalid/final.mp4" };
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const mapping = {
    id: MAPPING, creatorMappingId: "cm", remoteAccountId: ACCOUNT, platform: "INSTAGRAM",
    connectedAccountId: "ca", schedulable: true,
    creatorMapping: { id: "cm", creatorUserId: USER, campaignId: CAMPAIGN, revokedAt: null, campaign: { id: CAMPAIGN, userId: USER, archivedAt: null, fulfilment: "BOOSTED" }, creator: { role: "CREATOR", isCreatorEnabled: false } },
    connectedAccount: { id: "ca", userId: USER, campaignId: CAMPAIGN, platform: "INSTAGRAM", provider: "PARTNER", providerAccountId: String(ACCOUNT), platformUserId: `partner:swello:${ACCOUNT}`, accessToken: "", disconnectedAt: null },
  };
  const tables = () => ({
    scheduledPost: { findUnique: async () => ({ id: POST, userId: USER, campaignId: CAMPAIGN }), findUniqueOrThrow: async () => ({ id: POST, userId: USER, campaignId: CAMPAIGN }) },
    swelloAccountMapping: { findUnique: async () => mapping },
  });
  const seed = (state: string): JournalRow[] => [{
    id: "op-1", scheduledPostId: POST, accountMappingId: MAPPING, action: "SCHEDULE", revision: 1, state, version: 4,
    requestBody: body, requestHash: hash(body), remoteAccountId: ACCOUNT,
    firstAttemptAt: new Date(+now - 60_000), attemptToken: "lease", leaseExpiresAt: null,
    remoteContentId: state === "RECEIPT_CONFIRMED" ? 991 : null, remotePostId: state === "RECEIPT_CONFIRMED" ? "instagram_991" : null,
    receiptConfirmedAt: state === "RECEIPT_CONFIRMED" ? now : null, receiptObservedAt: null,
    refusalCode: state === "REFUSED" ? "REFUSED_BEFORE_SEND" : null,
    clientReference: "ripple-1", idempotencyKey: "key-1", authorizationSnapshot: null,
  }];
  const mint = (journal: ReplacementJournal) => prepareSwelloOperationInTx(
    { ...journal.client(), ...tables() } as never,
    { userId: USER, scheduledPostId: POST, accountMappingId: MAPPING, action: "SCHEDULE", revision: 2, requestBody: { ...body, caption: "second attempt" } },
    now,
  );

  it("REFUSED releases the post: a fresh SCHEDULE mints with no replacement grant", async () => {
    const journal = new ReplacementJournal(seed("REFUSED"));
    const minted = await mint(journal);
    expect(minted).toMatchObject({ action: "SCHEDULE", revision: 2, state: "INTENT" });
    expect(journal.rows.filter(row => row.action === "REPLACE")).toHaveLength(0);
    // This is only safe because REFUSED is proven-unsent evidence, never a
    // provider verdict. The vocabulary that carries it is closed.
    expect(SWELLO_ATTEMPT_REFUSAL_CODES).toEqual(["REFUSED_BEFORE_SEND"]);
    expect(SWELLO_TERMINAL_OPERATION_STATES).toContain("REFUSED");
  });

  it("an ACCEPTED schedule still demands the single-use replacement grant", async () => {
    await expect(mint(new ReplacementJournal(seed("RECEIPT_CONFIRMED")))).rejects.toMatchObject({ reason: "REPLACEMENT_NOT_AUTHORIZED" });
  });

  it.each(["UNKNOWN", "RECEIPT_PENDING", "CONFIRMATION_REQUIRED", "ATTEMPTING"])("an unresolved %s schedule still blocks any mint", async state => {
    await expect(mint(new ReplacementJournal(seed(state)))).rejects.toMatchObject({ reason: "OPERATION_PENDING" });
  });
});
