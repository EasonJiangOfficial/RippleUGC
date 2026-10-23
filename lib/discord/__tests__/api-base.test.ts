/**
 * THE DEFAULT MUST NOT MOVE.
 *
 * `DISCORD_API_BASE` was added purely so the sealed QA environment can point
 * every Discord call at a local stub. The whole value of that seam depends on
 * it being INERT everywhere else: unset (which is every real deployment) must
 * resolve to the exact string both modules held as a literal before, and a
 * blank/whitespace value — the shape a half-finished env file produces — must
 * not be able to displace it either.
 *
 * The pair of literals is also asserted here, because the hazard this closes
 * was two copies drifting apart, not one copy being wrong.
 */
import { describe, expect, it, afterEach } from "vitest";
import {
  DISCORD_API_DEFAULT_BASE,
  discordApiBase,
} from "@/lib/discord/api-base";

const REAL = "https://discord.com/api/v10";

describe("discordApiBase", () => {
  const original = process.env.DISCORD_API_BASE;
  afterEach(() => {
    if (original === undefined) delete process.env.DISCORD_API_BASE;
    else process.env.DISCORD_API_BASE = original;
  });

  it("the default is Discord's real v10 base, spelled out", () => {
    expect(DISCORD_API_DEFAULT_BASE).toBe(REAL);
  });

  it("resolves to the real base when the knob is unset", () => {
    delete process.env.DISCORD_API_BASE;
    expect(discordApiBase()).toBe(REAL);
  });

  it("treats blank and whitespace-only as unset, never as an empty base", () => {
    process.env.DISCORD_API_BASE = "";
    expect(discordApiBase()).toBe(REAL);
    process.env.DISCORD_API_BASE = "   ";
    expect(discordApiBase()).toBe(REAL);
  });

  it("uses the override when one is set, trimmed", () => {
    process.env.DISCORD_API_BASE = "  http://127.0.0.1:4100/discord/api/v10  ";
    expect(discordApiBase()).toBe("http://127.0.0.1:4100/discord/api/v10");
  });

  it("both former literals now come from this one derivation", async () => {
    delete process.env.DISCORD_API_BASE;
    const rest = await import("@/lib/discord/rest");
    expect(rest.DISCORD_API).toBe(REAL);
    // lib/messaging/discord.ts keeps its base private; assert it does not carry
    // a second literal any more.
    const fs = await import("node:fs");
    const src = fs.readFileSync("lib/messaging/discord.ts", "utf8");
    expect(src).not.toMatch(/=\s*"https:\/\/discord\.com\/api\/v10"/);
    expect(src).toContain("discordApiBase()");
  });
});
