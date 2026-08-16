/**
 * worker/discord-health — alerts on DEFINITIVE fails, stays quiet on unknown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const runDiscordHealthChecks = vi.fn();
const recordAlert = vi.fn();
const resolveAlert = vi.fn();

vi.mock("@/lib/discord/health", () => ({
  runDiscordHealthChecks: () => runDiscordHealthChecks(),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (input: unknown) => recordAlert(input),
  resolveAlert: (input: unknown) => resolveAlert(input),
}));

import { runDiscordHealthSweep } from "@/worker/discord-health";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

function report(checks: { id: string; label: string; state: "pass" | "fail" | "unknown" }[]) {
  return {
    checkedAt: "2026-08-15T00:00:00.000Z",
    environment: "test",
    rateLimited: false,
    checks: checks.map((c) => ({ ...c, detail: c.label })),
    envVars: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  recordAlert.mockResolvedValue(undefined);
  resolveAlert.mockResolvedValue(undefined);
});

describe("runDiscordHealthSweep", () => {
  it("alerts ERROR when any check is fail", async () => {
    runDiscordHealthChecks.mockResolvedValue(
      report([
        { id: "bot-token", label: "Bot token valid", state: "pass" },
        { id: "community-invite", label: "Community invite", state: "fail" },
      ]),
    );
    const summary = await runDiscordHealthSweep();
    expect(summary.failed).toBe(1);
    expect(recordAlert).toHaveBeenCalledTimes(1);
    const arg = recordAlert.mock.calls[0][0] as {
      source: string;
      code: string;
      severity: string;
      message: string;
    };
    expect(arg.source).toBe(ALERT_SOURCES.CRON_DISCORD_HEALTH);
    expect(arg.code).toBe(ALERT_CODES.DISCORD_HEALTH_CHECK_FAILED);
    expect(arg.severity).toBe("ERROR");
    expect(arg.message).toContain("community-invite");
    expect(resolveAlert).not.toHaveBeenCalled();
  });

  it("resolves the open incident when every check passes", async () => {
    runDiscordHealthChecks.mockResolvedValue(
      report([{ id: "bot-token", label: "Bot token valid", state: "pass" }]),
    );
    const summary = await runDiscordHealthSweep();
    expect(summary.failed).toBe(0);
    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).toHaveBeenCalledWith({
      source: ALERT_SOURCES.CRON_DISCORD_HEALTH,
      code: ALERT_CODES.DISCORD_HEALTH_CHECK_FAILED,
    });
  });

  it("does not alert on unknown-only (unconfigured or Discord did not answer)", async () => {
    runDiscordHealthChecks.mockResolvedValue(
      report([{ id: "bot-token", label: "Bot token valid", state: "unknown" }]),
    );
    const summary = await runDiscordHealthSweep();
    expect(summary.unknown).toBe(1);
    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).not.toHaveBeenCalled();
  });

  it("leaves a prior fail alert open when this run is unknown-only", async () => {
    runDiscordHealthChecks.mockResolvedValue(
      report([{ id: "community-invite", label: "Community invite", state: "unknown" }]),
    );
    const summary = await runDiscordHealthSweep();
    expect(summary.failed).toBe(0);
    expect(summary.unknown).toBe(1);
    expect(summary.passed).toBe(0);
    expect(recordAlert).not.toHaveBeenCalled();
    expect(resolveAlert).not.toHaveBeenCalled();
  });

  it("alerts when the runner throws", async () => {
    runDiscordHealthChecks.mockRejectedValue(new Error("network down"));
    const summary = await runDiscordHealthSweep();
    expect(summary.stoppedReason).toMatch(/network down/);
    expect(recordAlert).toHaveBeenCalledTimes(1);
    expect((recordAlert.mock.calls[0][0] as { message: string }).message).toMatch(
      /threw: network down/,
    );
  });
});
