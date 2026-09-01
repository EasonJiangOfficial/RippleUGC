/**
 * Tests for `summarizeWorkerLiveness` — the "is the worker alive?" answer the
 * admin panel renders.
 *
 * The trap this exists to prevent: `workerStartedAt` is written ONCE at boot,
 * so a crashed worker and a healthy worker show an identical boot stamp. The
 * derived answer must come from the newest RECURRING heartbeat instead, and
 * "never reported at all" must stay a distinct state from "reported long ago".
 */
import { describe, it, expect } from "vitest";
import {
  summarizeWorkerLiveness,
  WORKER_LIVE_WINDOW_MS,
  WORKER_QUIET_WINDOW_MS,
  type AllHeartbeats,
} from "@/lib/worker-heartbeat";

const NOW = Date.UTC(2026, 7, 31, 12, 0, 0);

function hb(service: string, agoMs: number) {
  return {
    service: service as never,
    status: "ok" as const,
    lastRunAt: new Date(NOW - agoMs).toISOString(),
    stale: false,
  };
}

function all(
  services: Record<string, ReturnType<typeof hb>>,
  workerStartedAt: string | null = null,
): AllHeartbeats {
  return { services, workerStartedAt };
}

describe("summarizeWorkerLiveness", () => {
  it("reports `never` when nothing has ever written a heartbeat", () => {
    const r = summarizeWorkerLiveness(all({}), NOW);
    expect(r.state).toBe("never");
    expect(r.lastSeenAt).toBeNull();
    expect(r.ageMs).toBeNull();
  });

  it("does NOT call the worker alive on a boot stamp alone", () => {
    // The whole point: a boot stamp from an hour ago with zero heartbeats
    // since is a worker that started and then stopped ticking.
    const r = summarizeWorkerLiveness(
      all({}, new Date(NOW - 60 * 60 * 1000).toISOString()),
      NOW,
    );
    expect(r.state).toBe("never");
    expect(r.startedAt).not.toBeNull();
  });

  it("is `alive` on a recent heartbeat and names which service wrote it", () => {
    const r = summarizeWorkerLiveness(
      all({
        "posting-bot": hb("posting-bot", 3 * 60 * 1000),
        "token-refresh": hb("token-refresh", 20 * 60 * 60 * 1000),
      }),
      NOW,
    );
    expect(r.state).toBe("alive");
    expect(r.lastSeenService).toBe("posting-bot");
    expect(r.ageMs).toBe(3 * 60 * 1000);
  });

  it("takes the NEWEST heartbeat, not the first or last key", () => {
    const r = summarizeWorkerLiveness(
      all({
        "token-refresh": hb("token-refresh", 90 * 60 * 1000),
        "escrow-disburse": hb("escrow-disburse", 4 * 60 * 1000),
        "alert-cleanup": hb("alert-cleanup", 50 * 60 * 1000),
      }),
      NOW,
    );
    expect(r.lastSeenService).toBe("escrow-disburse");
    expect(r.state).toBe("alive");
  });

  it("is `quiet` just past the live window and `down` past the quiet window", () => {
    const quiet = summarizeWorkerLiveness(
      all({ "posting-bot": hb("posting-bot", WORKER_LIVE_WINDOW_MS + 1) }),
      NOW,
    );
    expect(quiet.state).toBe("quiet");

    const down = summarizeWorkerLiveness(
      all({ "posting-bot": hb("posting-bot", WORKER_QUIET_WINDOW_MS + 1) }),
      NOW,
    );
    expect(down.state).toBe("down");
  });

  it("a day-old heartbeat is `down`, never a quiet timestamp", () => {
    const r = summarizeWorkerLiveness(
      all(
        { "token-refresh": hb("token-refresh", 26 * 60 * 60 * 1000) },
        new Date(NOW - 26 * 60 * 60 * 1000).toISOString(),
      ),
      NOW,
    );
    expect(r.state).toBe("down");
  });

  it("ignores an unparseable lastRunAt instead of reporting NaN age", () => {
    const r = summarizeWorkerLiveness(
      all({
        broken: { ...hb("broken", 0), lastRunAt: "not-a-date" },
        "posting-bot": hb("posting-bot", 60 * 1000),
      }),
      NOW,
    );
    expect(r.lastSeenService).toBe("posting-bot");
    expect(r.ageMs).toBe(60 * 1000);
  });
});
