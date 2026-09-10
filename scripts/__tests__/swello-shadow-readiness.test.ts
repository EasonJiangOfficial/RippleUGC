import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWELLO_LIVE_FLAGS } from "../../lib/swello/config";
import {
  printSwelloScheduleShadowPayload,
  runSwelloReadiness,
  swelloReadinessPlan,
} from "../check-swello-readiness";

const LIVE_KEY = "live-key-must-never-be-printed";
const now = new Date("2026-09-10T12:00:30.500Z");
const realFetch = globalThis.fetch;
const originalExit = process.exitCode;
let log: ReturnType<typeof vi.spyOn>;
const network = vi.fn(() => {
  throw new Error("the shadow payload probe reached the network");
});
const printed = () => JSON.parse(String(log.mock.calls[0][0]));

beforeEach(() => {
  process.exitCode = 0;
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  globalThis.fetch = network as unknown as typeof fetch;
  network.mockClear();
  vi.stubEnv("SWELLO_API_KEY", LIVE_KEY);
  for (const flag of SWELLO_LIVE_FLAGS) vi.stubEnv(flag, "false");
});
afterEach(() => {
  process.exitCode = originalExit;
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("prints the exact schedule request without sending it or reading the key", async () => {
  await printSwelloScheduleShadowPayload({ now: () => now });
  expect(network).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(0);
  const out = printed();
  expect(out).toMatchObject({
    mode: "SHADOW_SCHEDULE",
    sent: false,
    network: "NONE",
    apiKeyUsed: false,
    fixture: true,
  });
  expect(out.request).toMatchObject({
    method: "POST",
    url: "https://api.swello.ai/v1/schedule",
    path: "/v1/schedule",
    headers: {
      accept: "application/json",
      authorization: "Bearer [REDACTED]",
      "content-type": "application/json",
      "idempotency-key": "ripple-shadow-idempotency-key",
    },
  });
  // A minute-aligned +24h lead: inside the dispatcher's 2h..120d bounds.
  expect(out.request.body).toEqual({
    accounts: [1_000_001],
    video_url: "https://shadow.example.invalid/ripple-shadow-sample.mp4",
    caption:
      "Ripple shadow-mode sample caption.\nSecond line, sent byte-exact.",
    title: "Ripple shadow-mode sample",
    scheduled_for: "2026-09-11T12:00:00.000Z",
    client_reference: "ripple-shadow-client-reference",
  });
  // ⛳ MOVED TO THE NEW RULING: the post id used to be the fixed
  // `shadow-post-1000001` on every run. It now carries the run id, so two
  // artifacts are never the same two ids for two different things.
  expect(out.syntheticResponse.data.posts[0].id).toMatch(
    /^shadow-post-[0-9a-z]{12,32}-1000001$/,
  );
  expect(out.syntheticResponse.data.shadow_run_id).toBe(out.request.runId);
  expect(out.notes.join(" ")).toMatch(/schedule replay\/conflict/);
});

it("prints a fixture only: no real creator, caption, media URL or credential", async () => {
  await printSwelloScheduleShadowPayload({ now: () => now });
  const out = JSON.stringify(log.mock.calls);
  expect(out).not.toContain(LIVE_KEY);
  expect(out).not.toContain("shadow-mode-no-live-credential");
  expect(out).toContain("[REDACTED]");
});

it("needs no SWELLO_API_KEY at all", async () => {
  vi.stubEnv("SWELLO_API_KEY", undefined);
  await printSwelloScheduleShadowPayload({ now: () => now });
  expect(process.exitCode).toBe(0);
  expect(printed().request.path).toBe("/v1/schedule");
  expect(network).not.toHaveBeenCalled();
});

// ⛳ MOVED TO THE NEW RULING: the refusal used to name ONE flag, because shadow
// mode only consulted SWELLO_SCHEDULE_DISPATCH_ENABLED. It now refuses while
// ANY live Swello switch is on and names the ones that are.
it.each(SWELLO_LIVE_FLAGS)(
  "refuses while %s is on, and prints no payload",
  async (flag) => {
    vi.stubEnv(flag, "true");
    await printSwelloScheduleShadowPayload({ now: () => now });
    expect(process.exitCode).toBe(3);
    expect(printed()).toEqual({
      mode: "SHADOW_SCHEDULE",
      sent: false,
      refused: "SWELLO_LIVE_FLAGS_ON",
      flags: [flag],
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("/v1/schedule");
    expect(network).not.toHaveBeenCalled();
  },
);

/** ⛳ THE SENDING MODE IS NEVER THE FALLBACK. `--shadow-schedule` used to be the
 * only recognised argument and everything else — a typo, an extra shell word —
 * fell through to `checkSwelloReadiness()`, which makes three REAL requests
 * with the REAL key. */
describe("mode selection cannot fall through to the mode that sends", () => {
  it.each([[[]], [["--shadow-schedule"]]])(
    "resolves %j to the shadow payload",
    (argv) => {
      expect(swelloReadinessPlan(argv)).toEqual({ mode: "SHADOW_SCHEDULE" });
    },
  );

  it("resolves --live-readiness, and only that, to the sending mode", () => {
    expect(swelloReadinessPlan(["--live-readiness"])).toEqual({
      mode: "LIVE_READINESS",
    });
  });

  it.each([
    ["--shadow"],
    ["--shadow_schedule"],
    ["--dry-run"],
    ["--shadow-schedule", "--live-readiness"],
    ["--live-readiness", "extra"],
    ["--Shadow-Schedule"],
  ])("refuses %j rather than resolving it to a mode", (...argv) => {
    expect(swelloReadinessPlan(argv).mode).toBe("REFUSED");
  });

  it("makes no request and exits 2 on an argument it does not recognise", async () => {
    await runSwelloReadiness(["--shadow"], { now: () => now });
    expect(network).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
    expect(printed()).toMatchObject({
      mode: "REFUSED",
      sent: false,
      network: "NONE",
      reason: "UNRECOGNISED_ARGUMENTS",
      rejected: ["--shadow"],
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("/v1/schedule");
  });

  it("prints the shadow payload with no arguments at all", async () => {
    await runSwelloReadiness([], { now: () => now });
    expect(network).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
    expect(printed().mode).toBe("SHADOW_SCHEDULE");
  });

  it("never echoes an argument that does not look like a flag name", async () => {
    await runSwelloReadiness(["sk-live-do-not-print-me"], { now: () => now });
    const out = JSON.stringify(log.mock.calls);
    expect(out).not.toContain("sk-live-do-not-print-me");
    expect(out).toContain("UNPRINTABLE ARGUMENT");
    expect(network).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(2);
  });
});
