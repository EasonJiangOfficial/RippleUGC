import { describe, it, expect, vi, beforeEach } from "vitest";

const autoPingWin = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock("@/lib/alerts/auto-ping", () => ({ autoPingWin }));

import { autoPingTrendWins } from "../discord-auto-ping";
import type { CandidateAlert } from "../types";

function viralAlert(over: Partial<CandidateAlert> = {}): CandidateAlert {
  return {
    creatorId: "creator-1",
    alertType: "VIRAL_VELOCITY",
    severity: "WIN",
    period: "14d#post-1",
    title: "Viral post blowing up",
    message: "A post hit 150,000 views at 8,333/hour",
    context: { postId: "post-1", postViews: 150_000, viewsPerHour: 8333 },
    cooldownDays: 7,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("autoPingTrendWins", () => {
  it("auto-pings viral-velocity wins to the org Wins channel", async () => {
    const count = await autoPingTrendWins("org-1", [viralAlert()]);
    expect(count).toBe(1);
    expect(autoPingWin).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        alertType: "viral-velocity",
      }),
    );
  });

  it("ignores non-Discord trend types", async () => {
    const count = await autoPingTrendWins("org-1", [
      viralAlert({ alertType: "MOMENTUM_SURGE" }),
    ]);
    expect(count).toBe(0);
  });
});
