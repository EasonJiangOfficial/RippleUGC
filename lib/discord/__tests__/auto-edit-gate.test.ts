/**
 * lib/discord/auto-edit-gate — the contract another lane will import.
 *
 * The two failure modes this feature exists to prevent are asserted directly:
 *   (a) auto-editing turning itself ON because a lookup errored, and
 *   (b) a creator being told they have not joined when the truth is that OUR
 *       bot is broken or Discord is down.
 *
 * Also pinned: this module must stay importable WITHOUT dragging in the editor
 * feature's internals, because the whole point is that the auto-edit lane can
 * adopt it without a file collision.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const { checkMock } = vi.hoisted(() => ({ checkMock: vi.fn() }));
vi.mock("../membership", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../membership")>()),
  checkDiscordMembershipForUser: checkMock,
}));

import { assertAutoEditingAllowed, toGateResult, DISCORD_LINK_PATH } from "../auto-edit-gate";
import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "../community-config";
import type { MembershipReason } from "../membership";

const ALL_REASONS: MembershipReason[] = [
  "member",
  "not_linked",
  "not_in_guild",
  "not_configured",
  "bot_misconfigured",
  "rate_limited",
  "unreachable",
];

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.DISCORD_COMMUNITY_INVITE_URL;
});
afterEach(() => {
  delete process.env.DISCORD_COMMUNITY_INVITE_URL;
});

describe("allowed is true for exactly one reason", () => {
  it("opens only on a confirmed membership", () => {
    expect(toGateResult({ member: true, reason: "member" }).allowed).toBe(true);
  });

  it.each(ALL_REASONS.filter((r) => r !== "member"))(
    "stays CLOSED on %s",
    (reason) => {
      expect(toGateResult({ member: false, reason }).allowed).toBe(false);
    },
  );

  it("refuses a self-contradictory answer (member:true with a failure reason)", () => {
    // Defense in depth against a future caller constructing this by hand.
    expect(toGateResult({ member: true, reason: "unreachable" }).allowed).toBe(false);
  });
});

describe("every outcome is honest and actionable", () => {
  it.each(ALL_REASONS)("%s carries a message and a join link", (reason) => {
    const result = toGateResult({ member: reason === "member", reason });
    expect(result.message.length).toBeGreaterThan(20);
    expect(result.joinUrl).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
    expect(result.actionLabel.length).toBeGreaterThan(0);
    expect(result.reason).toBe(reason);
  });

  it("tells an UNLINKED creator to connect, not to join", () => {
    const r = toGateResult({ member: false, reason: "not_linked" });
    expect(r.message).toMatch(/connect your discord/i);
    expect(r.userActionable).toBe(true);
  });

  it("tells a LINKED-but-absent creator to join the Ripple Discord", () => {
    const r = toGateResult({ member: false, reason: "not_in_guild" });
    expect(r.message).toMatch(/join the ripple discord/i);
    expect(r.userActionable).toBe(true);
  });

  /**
   * ⛔ THE COPY IS AN INVITATION, NOT A CONDITION (owner, 2026-08-29: *"auto
   * editing shoudlnt need discord connection"*, superseding their 2026-08-14
   * *"for autoediting the user must be in the discord server"*). Nothing on
   * this path refuses a creator any more, so a sentence claiming auto-editing
   * is off, unavailable or waiting on Discord would be a plain lie about
   * software that is working. Every outcome, because the infrastructure ones
   * carried that claim too.
   */
  it.each([
    "member",
    "not_linked",
    "not_in_guild",
    "not_configured",
    "bot_misconfigured",
    "rate_limited",
    "unreachable",
  ] as const)("%s never claims auto-editing is blocked or conditional", (reason) => {
    const r = toGateResult({ member: reason === "member", reason });
    expect(r.message).not.toMatch(/auto-editing (is|stays) (off|unavailable|temporarily)/i);
    expect(r.message).not.toMatch(/auto-editing is for members/i);
    expect(r.message).not.toMatch(/to turn it on/i);
    expect(r.message).not.toMatch(/it'll unlock/i);
  });

  it.each(["not_configured", "bot_misconfigured", "rate_limited", "unreachable"] as const)(
    "%s does NOT blame the creator and is not marked user-actionable",
    (reason) => {
      const r = toGateResult({ member: false, reason });
      expect(r.userActionable).toBe(false);
      // The specific bug this guards: telling someone who HAS joined that they
      // have not, because we could not check.
      expect(r.message).not.toMatch(/you (have not|haven't) joined/i);
      expect(r.message).not.toMatch(/join the server with the account/i);
    },
  );

  it("surfaces the retry-after in SECONDS for a rate-limited answer", () => {
    const r = toGateResult({ member: false, reason: "rate_limited", retryAfterMs: 2_400 });
    expect(r.retryAfterSeconds).toBe(3); // rounded UP — never advise retrying too early
  });

  it("omits retryAfterSeconds entirely when there is none", () => {
    expect("retryAfterSeconds" in toGateResult({ member: true, reason: "member" })).toBe(false);
  });

  it("honours an overridden invite url", () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/rotated";
    expect(toGateResult({ member: false, reason: "not_in_guild" }).joinUrl).toBe(
      "https://discord.gg/rotated",
    );
  });
});

describe("assertAutoEditingAllowed — never throws into a caller's request", () => {
  it("passes a confirmed member", async () => {
    checkMock.mockResolvedValue({ member: true, reason: "member" });
    expect((await assertAutoEditingAllowed("u1")).allowed).toBe(true);
  });

  it("closes the gate when the membership check THROWS", async () => {
    checkMock.mockRejectedValue(new Error("boom"));
    const r = await assertAutoEditingAllowed("u1");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("unreachable");
    expect(r.message.length).toBeGreaterThan(20);
  });

  it("forwards the userId it was given", async () => {
    checkMock.mockResolvedValue({ member: true, reason: "member" });
    await assertAutoEditingAllowed("user-42");
    expect(checkMock).toHaveBeenCalledWith("user-42");
  });
});

describe("the module stays self-contained (so another lane can adopt it)", () => {
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("imports nothing from the editor feature or the composer", () => {
    // Comments in this file (and in the module) legitimately NAME those paths;
    // strip them before matching or the docblock outranks the real code.
    const src = stripComments(
      readFileSync(path.join(process.cwd(), "lib/discord/auto-edit-gate.ts"), "utf8"),
    );
    const specifiers = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const spec of specifiers) {
      expect(spec).not.toMatch(/^@\/lib\/editor\//);
      expect(spec).not.toMatch(/^@\/components\/posts\/composer/);
      expect(spec).not.toMatch(/^@\/app\/api\/editing/);
    }
  });

  it("exposes the link path a caller needs for the 'not linked' CTA", () => {
    expect(DISCORD_LINK_PATH).toBe("/api/oauth/discord/link");
  });
});
