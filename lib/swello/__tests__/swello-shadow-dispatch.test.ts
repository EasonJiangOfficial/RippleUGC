/** ⛳ MOVED TO THE NEW RULING — A SHADOW RUN OWNS NO ROW.
 *
 * This file used to pin `dispatchSwelloScheduleInShadow` (lib/swello/
 * shadow-dispatch.ts), which ran the REAL dispatcher against the REAL database:
 * it took the operation's claim (version bump + attempt token) and
 * `recordSwelloAttempt` wrote RECEIPT_PENDING with a fixed content id of
 * 2147483647 and `shadow-post-<account>` onto a real row — a row the receipt
 * reconciler selects under a DIFFERENT flag
 * (receipt-reconciliation.ts) and takes LIVE provider GETs for. The only thing keeping a shadow run off
 * production was a comment.
 *
 * The old assertions ("claims, builds the payload, records the attempt",
 * "marks what it wrote to the journal as unmistakably synthetic") pinned that
 * behaviour, so they move here, inverted: the dispatcher turns a shadow
 * transport away at the door, before the first database read, and NOTHING is
 * claimed or recorded — under every switch state, not just while dispatch is on.
 * The wire artifact those assertions were really about is now pinned, with no
 * database at all, in `swello-shadow-transport.test.ts` and
 * `scripts/__tests__/swello-shadow-readiness.test.ts`.
 *
 * The "the live path is unchanged" cases below are carried over untouched.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  claim: vi.fn(),
  record: vi.fn(),
}));
const swelloSwitch = vi.hoisted(() => ({ enabled: false }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): `SWELLO_LIVE_FLAGS` — the five-element
// list of env switches this file used to iterate — no longer exists, because the
// five flags no longer exist. There is ONE admin kill switch
// (`SiteSettings.swelloEnabled`), so "a box that is live on one path and idle on
// another" is no longer an expressible state and the enumeration it needed is
// gone by construction. Both switch states are still exercised below.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));
vi.mock("@/lib/prisma", () => ({
  prisma: { swelloOperation: { findUnique: mocks.find } },
}));
vi.mock("../operation-journal", async (original) => ({
  ...(await original<typeof import("../operation-journal")>()),
  recordSwelloAttempt: mocks.record,
}));
vi.mock("../authorized-claim", async (original) => ({
  ...(await original<typeof import("../authorized-claim")>()),
  claimAuthorizedSwelloSchedule: mocks.claim,
}));
import { dispatchSwelloSchedule } from "../dispatcher";
import { canonicalSwelloRequest } from "../operation-journal";
import { createSwelloShadowTransport } from "../shadow-transport";

const LIVE_KEY = "live-key-must-never-be-recorded";
const now = new Date("2026-09-07T17:00:00Z");
const body = {
  accounts: [287],
  video_url: "https://media.example.invalid/final.mp4",
  caption: "  exact\ncaption  ",
  scheduled_for: "2026-09-08T17:00:00Z",
};
const hash = (value: unknown) =>
  createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const source = {
  kind: "ripple-swello-source-v2",
  video: { id: "synthetic-video" },
};
const authorization = (requestBody: Record<string, unknown>) => ({
  kind: "ripple-swello-authorized-v1",
  groupId: "625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1",
  revision: 1,
  source,
  sourceHash: hash(source),
  expectedOperationCount: 1,
  operationIds: ["operation"],
  operationHashes: { operation: hash(requestBody) },
  media: {
    issuedAt: now.toISOString(),
    expiresAt: new Date(+now + 3_600_000).toISOString(),
    sourceHash: hash(source.video),
  },
  credit: { accountId: "credit", required: 0.5, charged: 0.5, refunded: 0 },
});
const make = (requestBody: Record<string, unknown> = body) => ({
  id: "operation",
  action: "SCHEDULE",
  version: 0,
  requestBody,
  authorizationSnapshot: authorization(requestBody),
  requestHash: hash(requestBody),
  remoteAccountId: 287,
  clientReference: "reference",
  idempotencyKey: "immutable-key",
  accountMapping: { platform: "INSTAGRAM" },
});
const realFetch = globalThis.fetch;
const network = vi.fn(() => {
  throw new Error("a shadow transport reached the network");
});

beforeEach(() => {
  swelloSwitch.enabled = false;
  vi.stubEnv("SWELLO_API_KEY", LIVE_KEY);
  mocks.find.mockReset().mockResolvedValue(make());
  mocks.claim
    .mockReset()
    .mockImplementation(async () => ({
      ...make(),
      version: 1,
      attemptToken: "lease-token",
    }));
  mocks.record.mockReset().mockResolvedValue({ state: "RECEIPT_PENDING" });
  network.mockClear();
  globalThis.fetch = network as unknown as typeof fetch;
});
afterEach(() => {
  vi.unstubAllEnvs();
  globalThis.fetch = realFetch;
});

const dispatchWithShadowTransport = () =>
  dispatchSwelloSchedule(
    { operationId: "operation", userId: "creator" },
    { fetch: createSwelloShadowTransport({ now: () => now }).fetch, now: () => now },
  );

describe("a shadow transport never reaches persistence", () => {
  it("is refused before the first database read, with the live switch off", async () => {
    expect(await dispatchWithShadowTransport()).toEqual({
      status: "SKIPPED",
      reason: "DISABLED_OR_UNCONFIGURED",
    });
    expect(mocks.find).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });

  it(
    "is refused the same way while the Swello kill switch is on",
    async () => {
      swelloSwitch.enabled = true;
      expect(await dispatchWithShadowTransport()).toEqual({
        status: "SKIPPED",
        reason: "DISABLED_OR_UNCONFIGURED",
      });
      expect(mocks.find).not.toHaveBeenCalled();
      expect(mocks.claim).not.toHaveBeenCalled();
      expect(mocks.record).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    },
  );

  it("records no journal attempt, so no synthetic remote id can ever enter a row", async () => {
    await dispatchWithShadowTransport();
    expect(mocks.record).not.toHaveBeenCalled();
    // The only remote ids a shadow run mints stay inside its own transport.
    const transport = createSwelloShadowTransport({ now: () => now });
    expect(transport.records).toHaveLength(0);
  });

  it("cannot be smuggled in as a live fetch", async () => {
    const transport = createSwelloShadowTransport({ now: () => now });
    const disguised = transport.fetch.bind(null) as unknown as typeof fetch;
    // A bound copy is a DIFFERENT function object, so it is not a marked shadow
    // transport — it therefore takes the LIVE path, which is disabled here.
    expect(
      await dispatchSwelloSchedule(
        { operationId: "operation", userId: "creator" },
        { fetch: disguised, now: () => now },
      ),
    ).toEqual({ status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" });
    expect(mocks.find).not.toHaveBeenCalled();
  });
});

describe("the live path is unchanged", () => {
  it("still refuses to dispatch with the flag off and a real fetch", async () => {
    expect(
      await dispatchSwelloSchedule(
        { operationId: "operation", userId: "creator" },
        {},
      ),
    ).toEqual({ status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" });
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it("still uses the live key, not the shadow credential, when the switch is on", async () => {
    swelloSwitch.enabled = true;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{}", { status: 500 }));
    await dispatchSwelloSchedule(
      { operationId: "operation", userId: "creator" },
      { fetch: fetcher, now: () => now },
    );
    expect(fetcher).toHaveBeenCalledOnce();
    const headers = (
      fetcher.mock.calls[0][1] as { headers: Record<string, string> }
    ).headers;
    expect(headers.Authorization).toBe(`Bearer ${LIVE_KEY}`);
  });
});
