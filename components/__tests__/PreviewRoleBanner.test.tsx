// @vitest-environment jsdom
/**
 * PreviewRoleBanner — the read-only "Preview as a role" affordance.
 * Renders nothing unless the status endpoint reports a live preview; shows
 * "Viewing as <name> (<role>) — read-only" + an Exit that POSTs the exit route
 * and navigates home.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/brand/dashboard" }));

import { PreviewRoleBanner } from "@/components/PreviewRoleBanner";

const assignMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom's window.location.assign is a non-configurable no-op; override it.
  Object.defineProperty(window, "location", {
    value: { assign: assignMock, href: "http://localhost/brand/dashboard" },
    writable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubStatus(status: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return { ok: true, json: async () => ({ ok: true, home: "/brand/dashboard" }) };
      }
      return { ok: true, json: async () => status };
    }),
  );
}

describe("PreviewRoleBanner", () => {
  it("renders nothing when not previewing", async () => {
    stubStatus({ previewing: false, role: null, name: null, home: null });
    const { container } = render(<PreviewRoleBanner />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("shows 'Viewing as <name> (<role>) — read-only' + Exit when previewing", async () => {
    stubStatus({
      previewing: true,
      role: "MANAGER",
      name: "Casey",
      home: "/brand/dashboard",
    });
    render(<PreviewRoleBanner />);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    const banner = screen.getByRole("status");
    expect(banner.textContent).toContain("Viewing as");
    expect(banner.textContent).toContain("Casey");
    expect(banner.textContent).toContain("(Manager)");
    expect(banner.textContent).toContain("read-only");
    expect(screen.getByRole("button", { name: /exit preview/i })).toBeTruthy();
  });

  it("formats HEAD_EDITOR and VA role labels", async () => {
    stubStatus({ previewing: true, role: "HEAD_EDITOR", name: "Sam", home: "/community/dashboard" });
    render(<PreviewRoleBanner />);
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(screen.getByRole("status").textContent).toContain("(Head Editor)");
  });

  it("Exit POSTs the exit route then navigates to the returned home", async () => {
    stubStatus({ previewing: true, role: "VA", name: "Jo", home: "/community/dashboard" });
    render(<PreviewRoleBanner />);
    await waitFor(() => expect(screen.getByRole("button", { name: /exit preview/i })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /exit preview/i }));

    await waitFor(() => {
      const postCall = vi
        .mocked(fetch)
        .mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST");
      expect(postCall?.[0]).toBe("/api/org/preview-role/exit");
    });
    await waitFor(() => expect(assignMock).toHaveBeenCalledWith("/brand/dashboard"));
  });
});
