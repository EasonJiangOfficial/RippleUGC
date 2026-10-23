/**
 * lib/editor/__tests__/discord-gate-alert.test.ts
 *
 * ⛔ THE MISCONFIGURATION MUST BE LOUD (owner, 2026-08-29).
 *
 * The money waiver survived for weeks because nothing said it was happening.
 * Closing the gate fixes the payout; on its own it just moves the silence onto
 * the editor, who now cannot be paid for a reason no operator is told about. So
 * `not_configured` files an operator incident.
 *
 * The three properties that matter are all about NOT being noise, because an
 * alert that fires per editor per page load is an alert everyone turns off:
 *   · ONE row — no entity pointer, so every editor and every request dedupe
 *     into the same fingerprint with an occurrence count;
 *   · it CLOSES itself when the configuration comes back;
 *   · it is SILENT off prod-like runtimes, where Discord is unset by design.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

type AlertInput = Record<string, unknown>;
// `vi.hoisted`: the mock factories below are lifted above these declarations.
const { recordAlert, resolveAlert } = vi.hoisted(() => ({
  recordAlert: vi.fn(async (_input: Record<string, unknown>) => {}),
  resolveAlert: vi.fn(async (_input: Record<string, unknown>) => 0),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert, resolveAlert }));

vi.mock("@/lib/discord/community-config", () => ({
  isProdLikeDiscordRuntime: () => true,
  missingDiscordMembershipEnvVars: () => [
    "DISCORD_BOT_TOKEN",
    "DISCORD_COMMUNITY_GUILD_ID",
  ],
}));

// The module under test pulls Prisma in through its roadmap loader; the alert
// helper itself touches neither, so an empty client is enough to import it.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("../payout-account", () => ({ getEditorPayoutAccountView: vi.fn() }));
vi.mock("../tax-form", () => ({ getEditorTaxFormStatus: vi.fn() }));
vi.mock("@/lib/discord/payout-gate", () => ({ assertEditorPayoutAllowed: vi.fn() }));
vi.mock("@/lib/discord/creator-join-gate", () => ({
  discordJoinBlocks: (g: { reason: string }) =>
    g.reason === "not_linked" || g.reason === "not_in_guild",
}));

import { noteEditorDiscordGateConfig } from "../onboarding";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

beforeEach(() => {
  recordAlert.mockClear();
  resolveAlert.mockClear();
});

describe("noteEditorDiscordGateConfig", () => {
  it("files ONE operator incident naming the missing variables", async () => {
    await noteEditorDiscordGateConfig({ reason: "not_configured" }, true);

    expect(recordAlert).toHaveBeenCalledTimes(1);
    const input = recordAlert.mock.calls[0][0];
    expect(input.source).toBe(ALERT_SOURCES.EDITOR_PAYOUT_DISCORD_GATE);
    expect(input.code).toBe(ALERT_CODES.EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED);
    expect(input.severity).toBe("ERROR");
    // An operator has to be able to act on the message alone.
    expect(input.message).toContain("DISCORD_BOT_TOKEN");
    expect(String(input.message)).toMatch(/no editor can be paid/i);
    // ⛔ NO ENTITY POINTER. That is what collapses every editor and every page
    // load into one open row instead of one row each.
    expect(input).not.toHaveProperty("entityId");
    expect(input).not.toHaveProperty("entityType");
    expect(resolveAlert).not.toHaveBeenCalled();
  });

  it("stays ONE incident across many editors and many page loads", async () => {
    for (let i = 0; i < 5; i++) {
      await noteEditorDiscordGateConfig({ reason: "not_configured" }, true);
    }
    // Five calls, but every one carries the SAME (source, code) and no entity,
    // so `recordAlert` fingerprints them onto a single row — see lib/alerts.
    const fingerprints = recordAlert.mock.calls.map((c) => {
      return `${String(c[0].source)}:${String(c[0].code)}`;
    });
    expect(new Set(fingerprints).size).toBe(1);
  });

  it("RESOLVES the incident once the configuration is restored", async () => {
    await noteEditorDiscordGateConfig({ reason: "member" }, true);

    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).toHaveBeenCalledTimes(1);
    const input = resolveAlert.mock.calls[0][0];
    expect(input.source).toBe(ALERT_SOURCES.EDITOR_PAYOUT_DISCORD_GATE);
    expect(input.code).toBe(ALERT_CODES.EDITOR_PAYOUT_DISCORD_NOT_CONFIGURED);
  });

  it("resolves on any answer that proves the check is configured, even a refusal", async () => {
    // `not_in_guild` refuses the editor — but it PROVES we can ask Discord, so
    // the operator incident about our own config is genuinely over.
    for (const reason of ["not_linked", "not_in_guild", "rate_limited", "unreachable"] as const) {
      resolveAlert.mockClear();
      await noteEditorDiscordGateConfig({ reason }, true);
      expect(resolveAlert, `reason=${reason}`).toHaveBeenCalledTimes(1);
    }
    expect(recordAlert).not.toHaveBeenCalled();
  });

  it("is SILENT off a prod-like runtime — a laptop with no Discord env is not an incident", async () => {
    await noteEditorDiscordGateConfig({ reason: "not_configured" }, false);
    await noteEditorDiscordGateConfig({ reason: "member" }, false);

    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).not.toHaveBeenCalled();
  });
});
