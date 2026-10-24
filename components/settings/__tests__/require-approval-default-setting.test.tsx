// @vitest-environment jsdom
/**
 * Settings -> My planner -> "Require approval by default" (owner 2026-10-23):
 * one switch, OFF by default, the target of every "Change default in Settings"
 * deep link, read-only under View-as.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const impersonation = vi.hoisted(() => ({ readOnly: false }));
vi.mock("@/components/ImpersonationBanner", () => ({
  useImpersonation: () => ({ readOnly: impersonation.readOnly, viewingName: null }),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

import { MyDashboardVisibilityCard } from "@/components/settings/MyDashboardVisibilityCard";
import { REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF, REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID } from "@/lib/posts/new-post-defaults";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  impersonation.readOnly = false;
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const card = (requireApprovalByDefault?: boolean) =>
  render(<MyDashboardVisibilityCard hideRoadmap={false} hideTodos={false} requireApprovalByDefault={requireApprovalByDefault} />);

describe("the Settings row", () => {
  it("is one switch, labelled exactly, OFF by default", () => {
    card();
    const sw = screen.getByTestId("require-approval-default-toggle");
    expect(sw).toHaveAttribute("role", "switch");
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw.id).toBe(REQUIRE_APPROVAL_DEFAULT_SETTINGS_ID);
    expect(screen.getByText("Require approval by default")).toBeInTheDocument();
  });

  it("turning it on PATCHes requireApprovalByDefault: true", async () => {
    const user = userEvent.setup();
    card(false);
    await user.click(screen.getByTestId("require-approval-default-toggle"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/user/profile");
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ requireApprovalByDefault: true });
    expect(screen.getByTestId("require-approval-default-toggle")).toHaveAttribute("aria-checked", "true");
  });

  it("the deep link lands on the row: the hash focuses its switch", () => {
    expect(REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF).toBe("/settings#require-approval-default");
    window.history.replaceState(null, "", REQUIRE_APPROVAL_DEFAULT_SETTINGS_HREF);
    card();
    expect(document.activeElement).toBe(screen.getByTestId("require-approval-default-toggle"));
  });

  it("is read-only under View-as", () => {
    impersonation.readOnly = true;
    card();
    expect(screen.getByTestId("require-approval-default-toggle")).toBeDisabled();
  });
});
