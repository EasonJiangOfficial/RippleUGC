/**
 * lib/editor/__tests__/edit-request-discord-gate.test.ts
 *
 * ⛔ THERE IS NO DISCORD GATE ON THE CREATOR'S EDIT-REQUEST PATH ANY MORE.
 * This file used to prove the opposite. It is kept, inverted, because the rule
 * it now guards is the harder one to hold: a refusal that was deleted is very
 * easy to put back.
 *
 * ═══ TWO OWNER RULINGS, THE SECOND SUPERSEDING THE FIRST ════════════════════
 * 2026-08-14 (SUPERSEDED): *"for autoediting the user must be in the discord
 *   server, add a check to see if theyre in there."* `createEditRequest` 403'd
 *   `DISCORD_NOT_JOINED` on `not_linked`/`not_in_guild`, and
 *   `POST /api/posts/batch-plan` refused the whole batch up front.
 * 2026-08-29 (CURRENT), on a screenshot of the composer refusing to send clips:
 *   *"auto editing shoudlnt need discord connection"*. A creator with NO
 *   Discord link creates edit requests and batch plans normally — nothing
 *   refused, nothing disabled.
 *
 * ⛔ WHAT DID NOT CHANGE, AND MUST NOT LEAK: the EDITOR's payout gate
 * (`lib/editor/onboarding.ts`) still requires Discord by a SEPARATE and still
 * current ruling (2026-08-29: `not_configured` is indeterminate, work allowed,
 * money blocked), and the editor onboarding roadmap keeps its Discord step.
 * `lib/editor/__tests__/discord-gate-alert.test.ts` and
 * `lib/editor/__tests__/onboarding-roadmap-shared.test.ts` hold that line; the
 * last two cases here re-prove it from this file so a future "just delete the
 * Discord checks" sweep cannot take the money gate with it.
 *
 * The source guards at the bottom read SOURCE, not behaviour, because the
 * failure they guard is a NEW call site nobody wrote a behavioural test for.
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
 * of a Discord call. The mock survives the supersession on purpose — if a
 * refusal is ever re-added to `createEditRequest`, these cases must fail on the
 * REFUSAL rather than pass because no Discord answer was available.
 */
const discord = vi.hoisted(() => ({
  current: {
    allowed: true,
    reason: "member" as string,
    message: "You're in the Ripple Discord, so your private editing channel is there.",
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
        ? "Optional: join the Ripple Discord."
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

describe("createEditRequest — Discord refuses NOTHING here", () => {
  it("REGRESSION (owner 2026-08-29): a creator with NO Discord link is NOT refused, and the request is really created", async () => {
    for (const reason of ["not_linked", "not_in_guild"] as const) {
      fake.reset();
      fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
      await fake.seedCredits(CREATOR, 1000);
      discord.current = gate(reason);

      const res = await submit();
      // ⛔ The exact state the owner screenshotted: unlinked, sending clips.
      expect(res.ok, `reason=${reason} must NOT be refused`).toBe(true);
      // Not merely "not a 403" — the row exists, so nothing short-circuited
      // silently further down and called it a pass.
      expect(fake.editRequests.size, `reason=${reason} wrote no row`).toBe(1);
    }
  });

  it("no Discord answer of any kind refuses this path", async () => {
    for (const reason of [
      "not_linked",
      "not_in_guild",
      "not_configured",
      "bot_misconfigured",
      "rate_limited",
      "unreachable",
    ] as const) {
      fake.reset();
      fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A, name: "Nova" });
      await fake.seedCredits(CREATOR, 1000);
      discord.current = gate(reason);

      const res = await submit();
      expect(res.ok, `reason=${reason} must NOT block`).toBe(true);
    }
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

  it("`createEditRequest`'s module carries NO Discord refusal at all", () => {
    // The behavioural cases above can only see the paths they exercise. This
    // sees the file: a re-added guard, a re-added `DISCORD_NOT_JOINED` reason,
    // or a fresh import of either gate module turns it red on sight.
    const src = readFileSync(join(process.cwd(), "lib/editor/requests.ts"), "utf8");
    expect(src).not.toContain("DISCORD_NOT_JOINED");
    expect(src).not.toContain("assertAutoEditingAllowed");
    expect(src).not.toContain("discordJoinBlocks");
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
    // ⚠️ `lib/editor/pool.ts` (`acceptEditTask`) was the second gate until
    // #1376 removed the Ultra editor pool along with that file. The anti-drift
    // property is unchanged: this list is EXACT, so a third accept path that
    // re-derives "onboarded" still turns this red.
    expect(gates.sort()).toEqual(["lib/editor/requests.ts"]);
    for (const f of gates) {
      expect(
        readFileSync(f, "utf8"),
        `${f} must read the one completion predicate`,
      ).toContain("isEditorOnboardingComplete(");
    }
  });

  it("NOTHING in production consumes the auto-edit gate to decide anything", () => {
    // Since 2026-08-29 the gate is a read for DISPLAY only. Exactly one
    // production file may call it — the status endpoint the composer's nudge
    // fetches — and that endpoint decides nothing. A second caller is, by
    // construction, somebody about to gate auto-editing on Discord again.
    const callers = productionFiles().filter((f) => {
      const src = readFileSync(f, "utf8");
      if (f === "lib/discord/auto-edit-gate.ts") return false; // declares it
      return (
        src.includes('from "@/lib/discord/auto-edit-gate"') &&
        src.includes("assertAutoEditingAllowed(")
      );
    });
    expect(callers).toEqual(["app/api/discord/auto-edit-gate/route.ts"]);
  });

  it("the batch-plan route no longer pre-flights Discord", () => {
    const src = readFileSync(
      join(process.cwd(), "app/api/posts/batch-plan/route.ts"),
      "utf8",
    );
    expect(src).not.toContain("assertAutoEditingAllowed");
    expect(src).not.toContain("AUTO_EDIT_GATE_CLOSED");
  });

  /**
   * ⛔ NO LEAK INTO MONEY. The creator-side supersession above must not travel
   * to the EDITOR's payout gate, which still requires Discord (owner,
   * 2026-08-29 — the separate, still-current ruling). Source-level, because the
   * way this breaks is a sweep that deletes "the Discord checks" wholesale.
   */
  it("the editor PAYOUT gate still asks `discordJoinBlocks`", () => {
    const src = readFileSync(join(process.cwd(), "lib/editor/onboarding.ts"), "utf8");
    expect(src).toContain('from "@/lib/discord/creator-join-gate"');
    expect(src).toContain("discordJoinBlocks(");
  });

  it("the editor onboarding roadmap still has its Discord step", () => {
    const src = readFileSync(
      join(process.cwd(), "components/editor/EditorOnboardingView.tsx"),
      "utf8",
    );
    expect(src).toContain("AutoEditGateNoticeBody");
    expect(src).toContain("roadmap.discord");
  });
});
