// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AdminOverviewHarness } from "@/app/review/harness/admin-overview/AdminOverviewHarness";

vi.mock("@/app/review/harness/admin-overview/CompactAdminFixtures", () => ({ CompactManageFixture: () => null, CompactSettingsFixture: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("installs fixtures before children in StrictMode, refuses writes and restores the original fetch", async () => {
  const original = vi.fn();
  vi.stubGlobal("fetch", original);
  const { unmount } = render(<StrictMode><AdminOverviewHarness state="ready" dark={false} view="stats" restricted={false} /></StrictMode>);
  expect(await screen.findByText("4 payout requests")).toBeInTheDocument();
  expect(original).not.toHaveBeenCalled();
  await expect(window.fetch("/api/admin/editor-withdrawals", { method: "POST" })).rejects.toThrow("blocks mutations");
  await expect(window.fetch("/api/unexpected")).rejects.toThrow("Unexpected fixture read");
  unmount();
  expect(window.fetch).toBe(original);
});

it("hides forbidden queues and navigation groups in the restricted fixture", async () => {
  render(<AdminOverviewHarness state="ready" dark={false} view="stats" restricted />);
  expect(await screen.findByText(/No attention queues/)).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Money" })).not.toBeInTheDocument();
  expect(screen.queryByText("4 payout requests")).not.toBeInTheDocument();
});
