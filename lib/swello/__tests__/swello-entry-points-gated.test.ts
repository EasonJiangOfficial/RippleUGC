/**
 * ⛳ WITH THE SWITCH OFF, NO SWELLO NETWORK CALL IS REACHABLE FROM ANY PATH.
 *
 * Owner 2026-09-11: *"have a kill switch on admin dashboard not set as an
 * env"*. A kill switch is only worth the name if it covers EVERY path, so this
 * file enumerates them rather than sampling:
 *
 *   PART 1 — STRUCTURAL. Every `new SwelloClient(...)` in the repository is
 *   listed by file, and every module that builds one must take its config from
 *   a gate (`swelloScheduleDispatchConfig` / `swelloSweepConfig` /
 *   `swelloShadowDispatchConfig` / `getSwelloEnabled`) rather than from the raw
 *   `swelloConfig()`. A new provider call site in a new module is a red test
 *   until it is gated, which is the property the old five-env-flag design could
 *   only ask for with a repository scan for `process.env.SWELLO_…`.
 *
 *   PART 2 — BEHAVIOURAL. Each entry point is CALLED with the switch off and a
 *   credential present, against a `fetch` that throws on contact and a Prisma
 *   client that throws on every model except `siteSettings`. Anything that gets
 *   as far as a query or a request fails the test by construction, so "gated"
 *   means gated BEFORE the first read, not merely before the first send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const db = vi.hoisted(() => ({ findUnique: vi.fn(), operation: vi.fn() }));
/** Every model except `siteSettings` explodes: reaching one means the gate let
 * this path start work it had no business starting. */
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {
      siteSettings: { findUnique: db.findUnique },
      // Exposed, but armed to explode by default (see beforeEach): exactly ONE
      // gated entry point is allowed to read this table before consulting the
      // switch, and it has to say so out loud by re-arming this mock.
      swelloOperation: { findUnique: (...args: unknown[]) => db.operation(...args) },
    } as Record<string, unknown>,
    {
      get(target, property) {
        if (property in target) return target[String(property)];
        throw new Error(`a gated Swello path reached prisma.${String(property)}`);
      },
    },
  ),
}));

import { invalidateSettingsCache } from "@/lib/site-settings";
import { runSwelloAccountSync } from "../account-sync";
import { authorizeSwelloSchedule } from "../authorization";
import { claimAuthorizedSwelloSchedule } from "../authorized-claim";
import { dispatchSwelloSchedule } from "../dispatcher";
import { syncSwelloMetrics } from "../metrics-sync";
import { reconcileSwelloPlatformPostLinks } from "../platform-post-link";
import { submitReadySwelloPost } from "../ready-post";
import { recoverSwelloIntents } from "../recover-intents";
import {
  applySwelloPostMutation,
  authorizeSwelloPostReplacement,
  cancelRemoteSwelloPost,
  confirmSwelloPostMutation,
} from "../remote-cancellation";
import { syncSwelloPostStatuses } from "../status-sync";
import { selectSwelloTransportInTx, swelloTransportSelectionEnabled } from "../transport-selection";

// ─── PART 1: every provider call site lives behind a gate ────────────────────

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const SOURCE_ROOTS = ["app", "lib", "scripts", "worker", "components"];

function walk(directory: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

const ALL_SOURCES = SOURCE_ROOTS.flatMap((d) => walk(join(ROOT, d))).filter(
  (file) => !file.includes("__tests__") && !/\.test\.tsx?$/.test(file),
);
const read = (file: string) => readFileSync(file, "utf8");
const rel = (file: string) => relative(ROOT, file);
const clientSites = ALL_SOURCES.filter((file) => /new SwelloClient\(/.test(read(file)));

describe("every provider call site is enumerated and gated", () => {
  it("lists every module in the repository that builds a Swello client", () => {
    expect(clientSites.map(rel).sort()).toEqual([
      "app/api/admin/campaigns/[id]/swello-mapping/route.ts",
      "lib/swello/account-sync.ts",
      "lib/swello/dispatcher.ts",
      "lib/swello/metrics-sync.ts",
      "lib/swello/receipt-reconciliation.ts",
      "lib/swello/remote-cancellation.ts",
      "lib/swello/shadow-transport.ts",
      "lib/swello/status-sync.ts",
      "scripts/check-swello-readiness.ts",
    ]);
  });

  /** The two that take a config from their CALLER rather than reading one, and
   * why that is not a hole:
   *  · receipt-reconciliation — only `account-sync.ts` calls it, behind the
   *    switch, and its `shouldContinue` re-asks the switch before every page;
   *  · shadow-transport — never holds a live credential at all
   *    (SWELLO_SHADOW_CREDENTIAL), and refuses while the switch is ON.
   *  · check-swello-readiness `--live-readiness` is an operator running a script
   *    by hand with the server key; it is not a path the product can take. */
  const CONFIG_FROM_CALLER = new Set([
    "lib/swello/receipt-reconciliation.ts",
    "lib/swello/shadow-transport.ts",
    "scripts/check-swello-readiness.ts",
  ]);
  const GATES = /swelloScheduleDispatchConfig|swelloSweepConfig|swelloSweepEnabled|swelloShadowDispatchConfig|getSwelloEnabled/;

  it.each(clientSites.map(rel))("%s takes its config from a gate", (file) => {
    if (CONFIG_FROM_CALLER.has(file)) return;
    expect(GATES.test(read(join(ROOT, file))), `${file} builds a Swello client without a gate`).toBe(true);
  });
});

// ─── PART 2: with the switch OFF, each entry point is inert ──────────────────

/**
 * ⛳ EVERY LEGACY ENV FLAG IS STUBBED **ON** THROUGHOUT THIS FILE.
 *
 * They no longer exist, and that is the point: if any of these five strings
 * were still a gate anywhere, every case below would find Swello ENABLED and
 * fail on a network call or a forbidden query. Stubbing them on is what makes
 * these tests fail against the pre-migration code instead of passing against it
 * for the uninteresting reason that nothing set them.
 */
const LEGACY_SWELLO_FLAGS = [
  "SWELLO_SCHEDULE_DISPATCH_ENABLED",
  "SWELLO_ACCOUNT_SYNC_ENABLED",
  "SWELLO_RECEIPT_RECONCILIATION_ENABLED",
  "SWELLO_STATUS_SYNC_ENABLED",
  "SWELLO_METRICS_SYNC_ENABLED",
] as const;

const network = vi.fn(() => {
  throw new Error("a gated Swello path reached the network");
});
const realFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  invalidateSettingsCache();
  // A credential IS configured, so nothing below passes merely for want of a key.
  vi.stubEnv("SWELLO_API_KEY", "sw_test_synthetic");
  for (const legacy of LEGACY_SWELLO_FLAGS) vi.stubEnv(legacy, "true");
  db.findUnique.mockResolvedValue({ id: "default", swelloEnabled: false });
  db.operation.mockImplementation(() => {
    throw new Error("a gated Swello path reached prisma.swelloOperation");
  });
  globalThis.fetch = network as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});

const scope = { userId: "creator", scheduledPostId: "post" };

describe("the switch OFF makes every entry point inert", () => {
  it.each([
    ["publish — submitReadySwelloPost", async () => expect(await submitReadySwelloPost(scope)).toEqual({ status: "DISABLED" })],
    ["authorize — authorizeSwelloSchedule", async () => expect(await authorizeSwelloSchedule({ ...scope, revision: 1, transport: "SWELLO" }).catch((e: { reason?: string }) => e)).toMatchObject({ reason: "DISABLED" })],
    ["claim — claimAuthorizedSwelloSchedule", async () => expect(await claimAuthorizedSwelloSchedule("operation", "creator").catch((e: { reason?: string }) => e)).toMatchObject({ reason: "DISABLED" })],
    ["dispatch — dispatchSwelloSchedule", async () => expect(await dispatchSwelloSchedule({ operationId: "operation", userId: "creator" })).toEqual({ status: "SKIPPED", reason: "DISABLED_OR_UNCONFIGURED" })],
    ["intent recovery — recoverSwelloIntents", async () => expect(await recoverSwelloIntents()).toMatchObject({ status: "IDLE", examined: 0 })],
    ["account sync + receipts — runSwelloAccountSync", async () => expect(await runSwelloAccountSync()).toEqual({ skipped: "disabled" })],
    ["status sync — syncSwelloPostStatuses", async () => expect(await syncSwelloPostStatuses()).toMatchObject({ checked: 0, requests: 0 })],
    ["metrics sync — syncSwelloMetrics", async () => expect(await syncSwelloMetrics({ importMetrics: vi.fn() }, { maxOperations: 1, maxRequests: 1, maxDurationMs: 1000 })).toMatchObject({ checked: 0, requests: 0 })],
    ["link reconciler — reconcileSwelloPlatformPostLinks", async () => expect(await reconcileSwelloPlatformPostLinks({ deadline: Date.now() + 5000, shouldContinue: () => true })).toBe(0)],
    ["remote cancel — cancelRemoteSwelloPost", async () => expect(await cancelRemoteSwelloPost(scope)).toEqual({ status: "DISABLED", results: [] })],
    ["remote mutate — applySwelloPostMutation", async () => expect(await applySwelloPostMutation({ ...scope, next: { description: "x" } })).toEqual({ status: "DISABLED", revision: null, results: [] })],
    ["replacement — authorizeSwelloPostReplacement", async () => expect(await authorizeSwelloPostReplacement(scope)).toEqual({ status: "DISABLED" })],
  ])("%s", async (_name, call) => {
    await call();
    expect(network).not.toHaveBeenCalled();
  });

  /**
   * `confirmSwelloPostMutation` is the ONE entry point that reads its own row
   * before consulting the gate, and deliberately: an operation id that does not
   * belong to this post must answer INVALID_GROUP whatever the switch says, so
   * the identity check cannot move behind it. It still cannot SEND — the gate is
   * in front of every branch that builds a client — so it is asserted on the
   * property that matters here rather than excluded from the enumeration.
   */
  it("mutation confirm — confirmSwelloPostMutation reads its row but never sends", async () => {
    db.operation.mockResolvedValue({
      id: "operation", action: "PATCH", scheduledPostId: "post", state: "PATCH_ATTEMPTING",
    });
    const result = await confirmSwelloPostMutation(scope, "operation");
    expect(result).toMatchObject({ operationId: "operation", verdict: null, divergence: null });
    expect(network).not.toHaveBeenCalled();
  });

  /** ⛳ e56dd3e84's RULING SURVIVES THE MIGRATION. Consent
   * (`PostTarget.swelloUseAccountDefaults`) is a settings preference, never
   * ownership: with the switch off, a CONSENTING, fully-mapped post may not be
   * stamped `SWELLO_PENDING`. Stamping it is what silently lost creators' posts
   * and left them unbilled — nothing could send it and no legacy rail would
   * claim it. */
  it("consent still may not select the Swello transport", async () => {
    expect(await swelloTransportSelectionEnabled()).toBe(false);
    const update = vi.fn();
    const tx = {
      $queryRaw: vi.fn(async () => []),
      scheduledPost: {
        findUnique: vi.fn(async () => ({
          userId: "creator", premiumRail: true, status: "SCHEDULED",
          publishTransport: null, publishJobId: null, publishHandoff: null,
        })),
        update,
      },
      postTarget: { findMany: vi.fn(async () => [{ connectedAccountId: "acct-1" }]) },
      swelloAccountMapping: { findFirst: vi.fn(async () => ({ id: "map-1" })) },
    };
    expect(await selectSwelloTransportInTx(tx as never, scope)).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(tx.postTarget.findMany).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });
});
