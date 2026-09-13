import { expect, it, vi } from "vitest";
import { logDrivePublishOutcome } from "../drive-publish-outcome";
const base = { postId: "synthetic-post", scheduledAt: new Date(), jobId: null, delayMs: null };
it.each([
  [{ status: "DISABLED" }, "DISABLED"],
  [{ status: "BLOCKED", reason: "TARGET_NOT_READY" }, "TARGET_NOT_READY"],
  [{ status: "PENDING_CONFIRMATION", groupId: "private-group", operations: [] }, "PENDING_CONFIRMATION"],
  [undefined, "UNCONFIRMED"],
] as const)("logs an actionable Swello outcome without provider payloads: %j", (swello, reason) => {
  const warn = vi.fn();
  logDrivePublishOutcome({ ...base, destination: "SWELLO", swello } as never, warn);
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0][0]).toContain("synthetic-post");
  expect(warn.mock.calls[0][0]).toContain(reason);
  expect(warn.mock.calls[0][0]).not.toContain("private-group");
});
it("redacts an unexpected reason rather than printing arbitrary data", () => {
  const warn = vi.fn();
  logDrivePublishOutcome({ ...base, destination: "SWELLO", swello: { status: "BLOCKED", reason: "https://secret.example/token" } }, warn);
  expect(warn.mock.calls[0][0]).toContain("UNCONFIRMED");
  expect(warn.mock.calls[0][0]).not.toContain("secret");
});
it.each(["PUBLISH_QUEUE", "EXTERNAL_SHEET"] as const)("leaves %s logging unchanged", destination => {
  const warn = vi.fn();
  logDrivePublishOutcome({ ...base, destination }, warn);
  expect(warn).not.toHaveBeenCalled();
});
it("does not warn on a confirmed receipt", () => {
  const warn = vi.fn();
  logDrivePublishOutcome({ ...base, destination: "SWELLO", swello: { status: "RECEIPT_PENDING", groupId: "private-group", operations: [] } }, warn);
  expect(warn).not.toHaveBeenCalled();
});
