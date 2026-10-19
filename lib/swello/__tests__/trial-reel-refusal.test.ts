import { expect, it } from "vitest";
import { classifySwelloMutationError, isRefusedTrialReelSchedule, SwelloError } from "../errors";

const http = (status: number, body: unknown) => new SwelloError("HTTP", "UNKNOWN_COMMIT", status, null, body);

// C6: Swello schedules nothing for these codes, so any 4xx carrying one is a
// definitive refusal of that one Instagram target, never an uncertain commit.
it.each([400, 403, 409, 422, 429])("a %i carrying a trial reel code is REFUSED (any letter case)", status => {
  expect(classifySwelloMutationError(http(status, { error: { code: "trial_reel_not_eligible" } }))).toEqual({ kind: "REFUSED", code: "TRIAL_REEL_NOT_ELIGIBLE" });
  expect(classifySwelloMutationError(http(status, { error: { code: "TRIAL_REEL_DAILY_CAP", message: "x" } }))).toEqual({ kind: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" });
  expect(classifySwelloMutationError(http(status, { error: { code: "Trial_Reel_Daily_Cap" } }))).toEqual({ kind: "REFUSED", code: "TRIAL_REEL_DAILY_CAP" });
});

it("a 5xx or a code-less 4xx keeps its old meaning", () => {
  expect(classifySwelloMutationError(http(503, { error: { code: "trial_reel_daily_cap" } }))).toMatchObject({ kind: "RETRYABLE" });
  expect(classifySwelloMutationError(http(409, { error: { code: "something_else" } }))).toEqual({ kind: "UNKNOWN" });
  expect(classifySwelloMutationError(http(422, "<html>"))).toEqual({ kind: "UNKNOWN" });
});

it("only a refused trial reel schedule with nothing at Swello counts", () => {
  const op = { action: "SCHEDULE", state: "REFUSED", refusalCode: "TRIAL_REEL_DAILY_CAP", remoteContentId: null, remotePostId: null } as const;
  expect(isRefusedTrialReelSchedule(op)).toBe(true);
  expect(isRefusedTrialReelSchedule({ ...op, refusalCode: "BOOSTED_POSTS_TOO_CLOSE" })).toBe(false);
  expect(isRefusedTrialReelSchedule({ ...op, state: "INTENT" } as never)).toBe(false);
  expect(isRefusedTrialReelSchedule({ ...op, remoteContentId: 5 } as never)).toBe(false);
  expect(isRefusedTrialReelSchedule({ ...op, action: "PATCH" } as never)).toBe(false);
});
