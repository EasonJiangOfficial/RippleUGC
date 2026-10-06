import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ authorize: vi.fn(), dispatch: vi.fn(), config: vi.fn() }));
vi.mock("../config", () => ({ swelloScheduleDispatchConfig: m.config }));
vi.mock("../authorization", async original => ({ ...(await original<typeof import("../authorization")>()), authorizeSwelloSchedule: m.authorize }));
vi.mock("../dispatcher", () => ({ dispatchSwelloSchedule: m.dispatch }));
import { SwelloAuthorizationRefusal } from "../authorization";
import { SwelloScheduleRefusal } from "../schedule-snapshot";
import { submitReadySwelloPost } from "../ready-post";
const input = { userId: "creator", scheduledPostId: "post" };
beforeEach(() => {
  vi.clearAllMocks();
  m.config.mockReturnValue({ apiKey: "synthetic" });
  m.authorize.mockResolvedValue({ groupId: "group", operationIds: ["one", "two"], replayed: false });
  m.dispatch.mockResolvedValue({ status: "RECEIPT_PENDING" });
});
describe("ready-post coordinator", () => {
  it("disabled does not read, charge or send", async () => {
    m.config.mockReturnValue(null);
    expect(await submitReadySwelloPost(input)).toEqual({ status: "DISABLED" });
    expect(m.authorize).not.toHaveBeenCalled(); expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("authorizes the complete stable revision before dispatching each target", async () => {
    const result = await submitReadySwelloPost(input);
    expect(m.authorize).toHaveBeenCalledExactlyOnceWith({ ...input, revision: 1, transport: "SWELLO" });
    expect(m.authorize.mock.invocationCallOrder[0]).toBeLessThan(m.dispatch.mock.invocationCallOrder[0]);
    expect(m.dispatch.mock.calls.map(call => call[0])).toEqual([{ operationId: "one", userId: "creator" }, { operationId: "two", userId: "creator" }]);
    expect(result.status).toBe("RECEIPT_PENDING");
  });
  it.each([new SwelloScheduleRefusal("UNSUPPORTED_SETTINGS"), new SwelloScheduleRefusal("UNSUPPORTED_FACEBOOK"), new SwelloAuthorizationRefusal("CREDIT_REFUSED"), new SwelloAuthorizationRefusal("PRIOR_OPERATION")])("surfaces typed refusal without any send", async error => {
    m.authorize.mockRejectedValueOnce(error);
    expect(await submitReadySwelloPost(input)).toEqual({ status: "BLOCKED", reason: error.reason });
    expect(m.dispatch).not.toHaveBeenCalled();
  });
  it("does not retry an unknown target and still handles its independent sibling", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "UNKNOWN" });
    const result = await submitReadySwelloPost(input);
    expect(result.status).toBe("PENDING_CONFIRMATION"); expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
  it("does not misreport a lost persistence response as successful or retry it", async () => {
    m.dispatch.mockRejectedValueOnce(new Error("private persistence detail"));
    const result = await submitReadySwelloPost(input);
    expect(result).toMatchObject({ status: "PENDING_CONFIRMATION", operations: [{ result: { status: "UNCONFIRMED" } }, { result: { status: "RECEIPT_PENDING" } }] });
    expect(JSON.stringify(result)).not.toContain("private"); expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
  it("a skipped dispatch is not an accepted receipt", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "SKIPPED", reason: "LEAD_TIME" });
    expect((await submitReadySwelloPost(input)).status).toBe("PENDING_CONFIRMATION");
  });
  it("a send-time slot refusal is returned as REFUSED with its message, not folded into pending", async () => {
    m.dispatch.mockResolvedValueOnce({ status: "REFUSED", reason: "BOOSTED_OUTSIDE_POSTING_WINDOW", message: "Swello would not accept this time: x" });
    const result = await submitReadySwelloPost(input);
    expect(result).toMatchObject({ status: "REFUSED", reason: "BOOSTED_OUTSIDE_POSTING_WINDOW", message: "Swello would not accept this time: x", groupId: "group" });
    expect(m.dispatch).toHaveBeenCalledTimes(2);
  });
});
