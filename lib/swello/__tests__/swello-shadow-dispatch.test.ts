import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  claim: vi.fn(),
  record: vi.fn(),
}));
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
import { dispatchSwelloScheduleInShadow } from "../shadow-dispatch";
import {
  createSwelloShadowTransport,
  SWELLO_SHADOW_CONTENT_ID,
  SwelloShadowRefused,
} from "../shadow-transport";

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
  throw new Error("shadow dispatch reached the network");
});

beforeEach(() => {
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "false");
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

const run = () =>
  dispatchSwelloScheduleInShadow(
    { operationId: "operation", userId: "creator" },
    { now: () => now, platform: "instagram" },
  );

describe("shadow dispatch runs the whole chain and sends nothing", () => {
  it("claims, builds the payload, records the attempt, and never calls the network", async () => {
    const outcome = await run();
    expect(mocks.find).toHaveBeenCalledOnce();
    expect(mocks.claim).toHaveBeenCalledWith(
      "operation",
      "creator",
      expect.any(Function),
      {
        version: 0,
        requestHash: make().requestHash,
        action: "SCHEDULE",
      },
    );
    expect(outcome).toEqual({
      sent: false,
      result: { status: "RECEIPT_PENDING" },
      request: {
        at: now.toISOString(),
        method: "POST",
        url: "https://api.swello.ai/v1/schedule",
        path: "/v1/schedule",
        headers: {
          accept: "application/json",
          authorization: "Bearer [REDACTED]",
          "content-type": "application/json",
          "idempotency-key": "immutable-key",
        },
        body: { ...body, client_reference: "reference" },
      },
    });
    expect(network).not.toHaveBeenCalled();
  });

  it("marks what it wrote to the journal as unmistakably synthetic", async () => {
    await run();
    expect(mocks.record).toHaveBeenCalledWith(
      {
        operationId: "operation",
        attemptToken: "lease-token",
        outcome: "RECEIPT_PENDING",
        remoteContentId: SWELLO_SHADOW_CONTENT_ID,
        remotePostId: "shadow-post-287",
        remoteScheduledFor: new Date(body.scheduled_for),
      },
      now,
    );
  });

  it("never carries the live key into the record", async () => {
    expect(JSON.stringify(await run())).not.toContain(LIVE_KEY);
  });

  it("needs no SWELLO_API_KEY", async () => {
    vi.stubEnv("SWELLO_API_KEY", undefined);
    expect((await run()).result).toEqual({ status: "RECEIPT_PENDING" });
    expect(network).not.toHaveBeenCalled();
  });

  it("reports the chain stopping early with no payload built", async () => {
    mocks.find.mockResolvedValue(null);
    expect(await run()).toEqual({
      sent: false,
      result: { status: "SKIPPED", reason: "NOT_FOUND" },
      request: null,
    });
  });
});

describe("shadow is unreachable while live dispatch is enabled", () => {
  beforeEach(() => vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true"));

  it("refuses at the entry point rather than quietly not sending", async () => {
    await expect(run()).rejects.toBeInstanceOf(SwelloShadowRefused);
    expect(mocks.find).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });

  it("skips before any database read when a shadow transport reaches the dispatcher directly", async () => {
    const transport = createSwelloShadowTransport({ now: () => now });
    expect(
      await dispatchSwelloSchedule(
        { operationId: "operation", userId: "creator" },
        { fetch: transport.fetch, now: () => now },
      ),
    ).toEqual({ status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" });
    expect(mocks.find).not.toHaveBeenCalled();
    expect(transport.records).toHaveLength(0);
    expect(network).not.toHaveBeenCalled();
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

  it("still uses the live key, not the shadow credential, when the flag is on", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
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
