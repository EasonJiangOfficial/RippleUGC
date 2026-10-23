/**
 * The two boosted-only crons stopped with boosted posting (2026-10-21, owner:
 * "turn off boosted posting across the board"). Their last Redis heartbeats
 * live up to 48h, so they must be RETIRED — not merely unregistered — or the
 * staleness monitor pages for a cron that is meant to be silent.
 */
import { describe, expect, it } from "vitest";
import {
  RETIRED_HEARTBEAT_SERVICES,
  STALE_THRESHOLDS,
} from "@/lib/worker-heartbeat";
import { HEARTBEAT_OWNER } from "@/lib/worker/roles";

describe("retired boosted heartbeats", () => {
  it.each(["swello-account-sync", "boosted-campaign-charges"])(
    "%s is retired and has no stale threshold or owning role",
    (service) => {
      expect(RETIRED_HEARTBEAT_SERVICES.has(service)).toBe(true);
      expect(service in STALE_THRESHOLDS).toBe(false);
      expect(service in HEARTBEAT_OWNER).toBe(false);
    },
  );
});
