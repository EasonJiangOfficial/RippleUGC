import { afterEach, expect, it, vi } from "vitest";

const report = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client-report", () => ({ reportClientError: report }));

const originalConsoleError = console.error;
afterEach(() => {
  console.error = originalConsoleError;
  vi.unstubAllGlobals();
  report.mockReset();
});

it("forwards a cyclic unhandled rejection through the registered listener without logging its payload", async () => {
  vi.resetModules();
  const listeners = new Map<string, EventListener>();
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
    fetch: vi.fn(),
  });
  const { initErrorCapture, getErrorLogs } = await import("../error-log");
  initErrorCapture();

  const reason: Record<string, unknown> = { message: "upload failed", token: "SECRET_TOKEN" };
  reason.self = reason;
  expect(() => listeners.get("unhandledrejection")!({ reason } as unknown as Event)).not.toThrow();
  expect(report).toHaveBeenCalledWith("unhandledrejection", reason);
  const entry = getErrorLogs().at(-1);
  expect(entry?.message).toBe("upload failed");
  expect(JSON.stringify(entry)).not.toContain("SECRET_TOKEN");
});
