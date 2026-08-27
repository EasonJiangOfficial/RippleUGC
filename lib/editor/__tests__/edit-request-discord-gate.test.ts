/**
 * lib/editor/__tests__/edit-request-discord-gate.test.ts
 *
 * ⛔ REGRESSION — LAUNCH BLOCKER 2: THE EDIT GATE WAS WRONG AT BOTH ENDS.
 *
 *   (a) `app/api/posts/batch-plan/route.ts` 403'd on ANY non-member answer —
 *       our own rate limit or a Discord outage refused every batch.
 *   (b) `app/api/editing/requests/route.ts` — the composer/slideout path, which
 *       is the door creators actually use — had NO Discord check at all.
 *
 * The rarely-used door was over-locked and the main door was wide open, and the
 * SPLIT is why neither was noticed: two independent checks, so fixing one told
 * nobody about the other.
 *
 * ═══ THE FIX IS ONE GATE, INSIDE `createEditRequest` ════════════════════════
 * Every path that creates an `EditRequest` routes through that one function, so
 * the gate cannot be skipped by adding a caller. It blocks on, and only on, a
 * DEFINITIVE refusal — `discordJoinBlocks`, the same predicate the creator
 * roadmap reads. The batch route keeps a pre-flight so a whole batch is refused
 * before any planner row is written, but it reads THE SAME predicate and is not
 * the authority.
 *
 * The source guards at the bottom are what stop this from splitting in two
 * again. They fail if a new caller invents its own creation path or its own
 * idea of which Discord answers are real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  resolveMailableUser: vi.fn(async () => null),
}));

/**
 * The MODULE is faked, not the network under it: this suite must not be capable
 * of a Discord call. `discordJoinBlocks` itself is deliberately NOT mocked —
 * it is the predicate under test.
 */
const discord = vi.hoisted(() => ({
  current: {
    allowed: true,
    reason: "member" as string,
    message: "You're in the Ripple Discord. Auto-editing is available.",
    joinUrl: "https://discord.gg/x",
    actionLabel: "Open Discord",
    userActionable: false,
  },
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: vi.fn(async () => discord.current),
}));

import { createEditRequest } from "@/lib/editor/requests";

const CREATOR = "u_creator";
const ORG_A = "org_a";

function gate(reason: string, allowed = false) {
  return {
    allowed,
    reason,
    message:
      reason === "not_in_guild" || reason === "not_linked"
        ? "Auto-editing is for members of the Ripple Discord."
        : "We couldn't check your Discord membership. This is on us, not you.",
    joinUrl: "https://discord.gg/x",
    actionLabel: "Join the Discord",
    userActionable: reason === "not_in_guild" || reason === "not_linked",
  };
}

async function submit() {
  return createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    brandId: ORG_A,
    title: "A job",
  });
}

beforeEach(async () => {
  fake.reset();
  discord.current = gate("member", true);
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
  await fake.seedCredits(CREATOR, 1000);
});

describe("createEditRequest — the ONE Discord gate", () => {
  it("REGRESSION (launch blocker 2b): the composer path IS gated — a definitive refusal is refused here, not only in the batch route", async () => {
    for (const reason of ["not_linked", "not_in_guild"] as const) {
      fake.reset();
      fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
      await fake.seedCredits(CREATOR, 1000);
      discord.current = gate(reason);

      const res = await submit();
      expect(res.ok, `reason=${reason} must be refused`).toBe(false);
      if (res.ok) throw new Error("unreachable");
      expect(res.status).toBe(403);
      expect(res.reason).toBe("DISCORD_NOT_JOINED");
      // ⛔ AND NOTHING WAS CHARGED OR CREATED. The refusal sits before the
      // transaction, so a blocked creator keeps their 4 credits.
      expect(fake.editRequests.size, `reason=${reason} wrote a row`).toBe(0);
    }
  });

  it("REGRESSION (launch blocker 2a): an INDETERMINATE answer does NOT block — an outage must not stop creators working", async () => {
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"] as const) {
      fake.reset();
      fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
      await fake.seedCredits(CREATOR, 1000);
      discord.current = gate(reason);

      const res = await submit();
      expect(res.ok, `reason=${reason} must NOT block`).toBe(true);
    }
  });

  it("`not_configured` does not block either — there is nothing to join on this deployment", async () => {
    discord.current = gate("not_configured");
    const res = await submit();
    expect(res.ok).toBe(true);
  });

  it("a confirmed member is unaffected", async () => {
    const res = await submit();
    expect(res.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ ANTI-DRIFT. These read SOURCE, not behaviour, because the failure they
 * guard is a NEW call site that nobody wrote a behavioural test for. The whole
 * blocker was two doors with two different rules; these fail the moment a third
 * door appears.
 */
const ROOTS = ["app", "lib", "worker", "components"];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "__tests__" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function productionFiles(): string[] {
  const cwd = process.cwd();
  return ROOTS.flatMap((r) => sourceFiles(join(cwd, r))).map((f) => f.slice(cwd.length + 1));
}

describe("anti-drift: every edit-request door routes through the one gate", () => {
  it("`createEditRequest` is the ONLY production writer of an EditRequest row", () => {
    const writers = productionFiles().filter((f) =>
      /\b(tx|prisma|client|db)\.editRequest\.create(Many)?\(/.test(readFileSync(f, "utf8")),
    );
    // A new creation path would bypass the Discord gate entirely, which is
    // exactly how the composer door ended up ungated.
    expect(writers).toEqual(["lib/editor/requests.ts"]);
  });

  it("the gate lives inside `createEditRequest` and reads `discordJoinBlocks`", () => {
    const src = readFileSync(join(process.cwd(), "lib/editor/requests.ts"), "utf8");
    expect(src).toContain("discordJoinBlocks");
    expect(src).toContain("DISCORD_NOT_JOINED");
  });

  /**
   * ⛔ BLOCKER 1'S OTHER ENFORCEMENT POINT. The Discord step blocks WORK through
   * `roadmap.complete`, and that is read in TWO places — `claimEditRequest`
   * (lib/editor/requests.ts) and `acceptEditTask` (lib/editor/pool.ts). Fixing
   * the roadmap fixes both ONLY while both keep reading the one predicate; a
   * third accept path that re-derives "onboarded" from the step list would
   * re-arm the outage lockout for half the product.
   */
  it("every claim/accept gate reads `isEditorOnboardingComplete`, never its own reading of the steps", () => {
    // Files that USE the flag to refuse — not the module that declares it, and
    // not the ones that merely name it in prose.
    const gates = productionFiles().filter((f) => {
      if (f === "lib/editor/onboarding.ts") return false;
      return /if\s*\(\s*EDITOR_ONBOARDING_BLOCKS_CLAIMING\s*\)/.test(
        readFileSync(f, "utf8"),
      );
    });
    // TOMBSTONE (#1376, "Remove the ULTRA plan and the Ultra editor pool"):
    // `acceptEditTask` in `lib/editor/pool.ts` WAS the second door. The whole
    // Ultra EditTask pool — module, route and nav row — is deleted, so the
    // list is now one entry. The anti-drift this case exists for is unchanged:
    // it is an EXACT list, so a THIRD door appearing still fails it, and the
    // per-file assertion below still proves the surviving door reads the one
    // predicate rather than re-deriving "onboarded" from the step list.
    expect(gates.sort()).toEqual(["lib/editor/requests.ts"]);
    for (const f of gates) {
      expect(
        readFileSync(f, "utf8"),
        `${f} must read the one completion predicate`,
      ).toContain("isEditorOnboardingComplete(");
    }
  });

  it("nothing refuses a creator on a raw `!gate.allowed` from the Discord gate", () => {
    // `assertAutoEditingAllowed` returns `allowed: false` for SEVEN reasons and
    // only two of them are about the creator. Any consumer that BLOCKS must ask
    // `discordJoinBlocks`; the status endpoint that merely REPORTS the payload
    // does not decide anything and is exempt.
    const EXEMPT = [
      // Defines the gate; its docblock quotes the import line.
      "lib/discord/auto-edit-gate.ts",
      // Reports the payload to the composer for display. Decides nothing.
      "app/api/discord/auto-edit-gate/route.ts",
    ];
    const offenders = productionFiles().filter((f) => {
      if (EXEMPT.includes(f)) return false;
      const src = readFileSync(f, "utf8");
      // CONSUMERS only — the module that defines the gate is not a consumer.
      if (!src.includes('from "@/lib/discord/auto-edit-gate"')) return false;
      return src.includes("assertAutoEditingAllowed(") && !src.includes("discordJoinBlocks");
    });
    expect(offenders).toEqual([]);
  });
});
