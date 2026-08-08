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

const { runMock } = vi.hoisted(() => ({ runMock: vi.fn() }));
vi.mock("@/lib/discord/provisioning", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/discord/provisioning")>()),
  runDiscordMemberProvisioning: runMock,
}));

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
      "lib/discord/auto-edit-gate.ts",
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
      "lib/discord/auto-edit-gate.ts",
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
