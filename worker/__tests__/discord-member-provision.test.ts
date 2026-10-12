/**
 * worker/discord-member-provision — the Railway-side clock.
 *
 * Thin by design (the logic lives in lib/discord/provisioning.ts), so what is
 * tested here is the ONE thing the wrapper is for: a cron tick must never
 * reject. `worker/index.ts` installs a process-level unhandledRejection
 * handler that logs + alerts rather than crashing, but an alert every ten
 * minutes because Discord is down is its own outage.
 *
 * Also pinned here: this module stays free of the worker-only runtime deps, so
 * the app/worker boundary in __tests__/architecture-invariants.test.ts keeps
 * holding without a new sanctioned crossing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const { runMock, recordAlertMock, resolveAlertMock } = vi.hoisted(() => ({
  runMock: vi.fn(),
  recordAlertMock: vi.fn(),
  resolveAlertMock: vi.fn(),
}));
vi.mock("@/lib/discord/provisioning", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/discord/provisioning")>()),
  runDiscordMemberProvisioning: runMock,
}));
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: recordAlertMock,
    resolveAlert: resolveAlertMock,
  }),
);

import { runDiscordMemberProvisioningSweep } from "@/worker/discord-member-provision";

const SUMMARY = {
  seen: 3,
  provisioned: 1,
  alreadyProvisioned: 2,
  failed: 0,
  departed: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("runDiscordMemberProvisioningSweep", () => {
  it("passes the summary straight through", async () => {
    runMock.mockResolvedValue(SUMMARY);
    expect(await runDiscordMemberProvisioningSweep()).toEqual(SUMMARY);
  });

  it("forwards the injected clock", async () => {
    runMock.mockResolvedValue(SUMMARY);
    const now = new Date("2026-08-03T09:00:00.000Z");
    await runDiscordMemberProvisioningSweep(now);
    expect(runMock).toHaveBeenCalledWith(now);
  });

  it("NEVER rejects — a thrown sweep becomes a summary with a reason", async () => {
    runMock.mockRejectedValue(new Error("prisma exploded"));
    const out = await runDiscordMemberProvisioningSweep();
    expect(out.provisioned).toBe(0);
    expect(out.stoppedReason).toContain("prisma exploded");
  });

  it("reports a non-Error throw without crashing", async () => {
    runMock.mockRejectedValue("just a string");
    expect((await runDiscordMemberProvisioningSweep()).stoppedReason).toContain("just a string");
  });
});

/**
 * E-3 (Discord silent failures, 2026-08-15): `git grep -c recordAlert --
 * lib/discord/` was zero. A revoked bot token made
 * `runDiscordMemberProvisioning` return an EMPTY summary
 * (seen/provisioned/failed/departed all 0, only `stoppedReason` set), and
 * `worker/index.ts`'s console.log is gated on those same counts being
 * non-zero — so the failure never even reached stdout, let alone an alert.
 * These lock the wiring in, using the SAME `recordAlert`/`resolveAlert`
 * system every other worker sweep uses (see e.g. worker/trend-ingest.ts).
 */
describe("E-3: the sweep alerts instead of going silent when the bot is broken", () => {
  it("RED-PROOF: a member-listing failure (a revoked bot token, e.g.) files an alert instead of vanishing", async () => {
    runMock.mockResolvedValue({
      seen: 0,
      provisioned: 0,
      alreadyProvisioned: 0,
      failed: 0,
      departed: 0,
      stoppedReason: "member listing failed: unauthorized",
    });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const input = recordAlertMock.mock.calls[0]![0] as { message: string };
    expect(input.message).toContain("member listing failed: unauthorized");
  });

  it("does NOT alert on an intentionally unconfigured deployment", async () => {
    runMock.mockResolvedValue({
      seen: 0,
      provisioned: 0,
      alreadyProvisioned: 0,
      failed: 0,
      departed: 0,
      stoppedReason: "not configured: DISCORD_BOT_TOKEN",
    });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("does NOT re-alert every tick while merely waiting out an already-recorded rate limit", async () => {
    runMock.mockResolvedValue({
      seen: 0,
      provisioned: 0,
      alreadyProvisioned: 0,
      failed: 0,
      departed: 0,
      stoppedReason: "waiting out a Discord rate limit until 2026-08-15T00:00:00.000Z",
    });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  it("resolves any open incident on a clean tick, and does not also fire a fresh alert", async () => {
    runMock.mockResolvedValue(SUMMARY); // no stoppedReason — a healthy tick
    await runDiscordMemberProvisioningSweep();
    expect(resolveAlertMock).toHaveBeenCalledTimes(1);
    expect(recordAlertMock).not.toHaveBeenCalled();
  });

  // ── REGRESSION, 2026-08-24. Only `rate_limited` / `unauthorized` /
  //    `forbidden` set `stoppedReason`. Every other per-member failure lets the
  //    loop run to the end, so the sweep looked clean and RESOLVED the open
  //    incident while members were still getting nothing. In production the 403
  //    incident was resolved at 00:50 in the very tick where two members failed.
  it("does not resolve the incident on a tick that finished with failures", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, seen: 3, failed: 2 });

    await runDiscordMemberProvisioningSweep();

    expect(resolveAlertMock).not.toHaveBeenCalled();
    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const input = recordAlertMock.mock.calls[0]![0] as { message: string };
    expect(input.message).toContain("2 of 3");
  });

  it("alerts when the sweep THROWS, not just when it returns a bad summary", async () => {
    runMock.mockRejectedValue(new Error("prisma exploded"));

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    const input = recordAlertMock.mock.calls[0]![0] as { message: string };
    expect(input.message).toContain("prisma exploded");
  });
});

describe("the app/worker boundary stays clean", () => {
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  const workerSrc = () =>
    stripComments(
      readFileSync(path.join(process.cwd(), "worker/discord-member-provision.ts"), "utf8"),
    );

  it("the worker module imports only from lib/, never the other way round", () => {
    // The docblock in this module legitimately NAMES bullmq/ioredis while
    // explaining the design — strip comments first or the prose outranks code.
    const specifiers = [...workerSrc().matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const spec of specifiers) {
      expect(spec.startsWith("@/lib/") || spec.startsWith("./") || spec.startsWith("../")).toBe(true);
    }
  });

  it("neither the worker module nor the provisioning core touches BullMQ/Redis", () => {
    const files = ["worker/discord-member-provision.ts", "lib/discord/provisioning.ts"];
    for (const rel of files) {
      const src = stripComments(readFileSync(path.join(process.cwd(), rel), "utf8"));
      for (const dep of ["bullmq", "ioredis", "@/worker/queue"]) {
        expect(src.includes(`"${dep}"`) || src.includes(`'${dep}'`)).toBe(false);
      }
    }
  });

  it("no lib/discord module imports from worker/", () => {
    // A lib -> worker import would invert the dependency and drag queue code
    // into the Next bundle.
    const files = [
      "lib/discord/provisioning.ts",
      "lib/discord/membership.ts",
      "lib/discord/rest.ts",
      "lib/discord/channel-plan.ts",
      "lib/discord/community-config.ts",
    ];
    for (const rel of files) {
      const src = stripComments(readFileSync(path.join(process.cwd(), rel), "utf8"));
      expect(src).not.toMatch(/from\s+["']@\/worker\//);
    }
  });

  it("no lib/discord module imports next/* or next-auth (the worker imports these)", () => {
    const files = [
      "lib/discord/provisioning.ts",
      "lib/discord/membership.ts",
      "lib/discord/rest.ts",
      "lib/discord/channel-plan.ts",
      "lib/discord/community-config.ts",
    ];
    for (const rel of files) {
      const src = stripComments(readFileSync(path.join(process.cwd(), rel), "utf8"));
      const specifiers = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
      for (const spec of specifiers) {
        expect(spec).not.toMatch(/^next(\/|$)/);
        expect(spec).not.toMatch(/^next-auth/);
        expect(spec).not.toBe("react");
      }
    }
  });
});

describe("a blocked free-tier removal (bot lacks Kick Members) is loud", () => {
  it("raises ONE ops alert naming the fix, without stoppedReason", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, freeTierRevokeBlocked: "forbidden" });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect(resolveAlertMock).not.toHaveBeenCalled();
    const input = recordAlertMock.mock.calls[0]![0] as { message: string };
    expect(input.message).toContain("cannot remove");
    expect(input.message).toContain("Kick Members");
    expect(input.message).toContain("Server Settings > Roles");
    expect(input.message).toContain("above UGC Creator");
  });

  it("names BOTH causes of a 403 and how many members were blocked this tick", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, freeTierRevokeBlocked: "forbidden", freeTierRevokeBlockedCount: 3 });

    await runDiscordMemberProvisioningSweep();

    const message = (recordAlertMock.mock.calls[0]![0] as { message: string }).message;
    expect(message).toContain("Kick Members");
    expect(message).toMatch(/highest role sits at or above the Ripple bot role/);
    expect(message).toContain("3 member(s) blocked this tick");
  });

  it("adds the kick advice to an alert that is already being raised", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, failed: 1, freeTierRevokeBlocked: "unauthorized" });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).toHaveBeenCalledTimes(1);
    expect((recordAlertMock.mock.calls[0]![0] as { message: string }).message).toContain("Kick Members");
  });

  it("does not alert, and resolves, when removals succeed", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, membersRemoved: 2, unlinkedRemoved: 3 });

    await runDiscordMemberProvisioningSweep();

    expect(recordAlertMock).not.toHaveBeenCalled();
    expect(resolveAlertMock).toHaveBeenCalledTimes(1);
  });

  it("names unlinked members in the blocked-kick advice too", async () => {
    runMock.mockResolvedValue({ ...SUMMARY, freeTierRevokeBlocked: "forbidden" });

    await runDiscordMemberProvisioningSweep();

    expect((recordAlertMock.mock.calls[0]![0] as { message: string }).message).toContain("free-tier or unlinked members");
  });
});
