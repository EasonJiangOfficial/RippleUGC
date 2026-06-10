// @vitest-environment jsdom
/**
 * Component tests for components/AdminImpersonationBanner.tsx — the persistent
 * "Logged in as X — admin session" banner + Exit wiring.
 *
 * Pins:
 *  - renders NOTHING when no act-as session is live,
 *  - renders the target's name (email fallback) when one is,
 *  - Exit POSTs /api/admin/impersonate/exit and navigates to the returned
 *    home (/admin), even when the exit response is malformed.
 *
 * The status fetch and window.location.assign are mocked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";

const mockUsePathname = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => mockUsePathname() }));

import { AdminImpersonationBanner } from "@/components/AdminImpersonationBanner";

const STATUS_PATH = "/api/admin/impersonate/status";
const EXIT_PATH = "/api/admin/impersonate/exit";

const TARGET = {
  id: "target-1",
  name: "Jomar",
  email: "jomar@x.com",
  image: null,
  role: "CREATOR",
  orgType: "BRAND",
  brandName: null,
  isCoachingAccount: false,
  teamMemberships: [],
};

function jsonResponse(body: unknown): Response {
  return { ok: true, json: async () => body } as unknown as Response;
}

let assignSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mockUsePathname.mockReturnValue("/dashboard");
  assignSpy = vi.fn();
  // Repo pattern (see KeepLiveForm.component.test.tsx): jsdom's location is
  // not spy-able directly, so replace it with a writable stand-in.
  Object.defineProperty(window, "location", {
    writable: true,
    value: { assign: assignSpy },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AdminImpersonationBanner", () => {
  it("renders nothing when no act-as session is live", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ impersonating: false, target: null })),
    );

    const { container } = render(<AdminImpersonationBanner />);
    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        STATUS_PATH,
        expect.objectContaining({ cache: "no-store" }),
      ),
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the status fetch fails (fail closed for UX)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false }) as Response));
    const { container } = render(<AdminImpersonationBanner />);
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the target's name and the admin-session label while live", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ impersonating: true, target: TARGET })),
    );

    render(<AdminImpersonationBanner />);
    expect(await screen.findByText("Jomar")).toBeInTheDocument();
    expect(screen.getByText(/admin session/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /exit/i })).toBeInTheDocument();
  });

  it("falls back to the target's email when there is no name", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          impersonating: true,
          target: { ...TARGET, name: null },
        }),
      ),
    );

    render(<AdminImpersonationBanner />);
    expect(await screen.findByText("jomar@x.com")).toBeInTheDocument();
  });

  it("Exit POSTs the exit route and navigates to the returned home", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === STATUS_PATH) {
        return jsonResponse({ impersonating: true, target: TARGET });
      }
      if (url === EXIT_PATH && init?.method === "POST") {
        return jsonResponse({ ok: true, home: "/admin" });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AdminImpersonationBanner />);
    const exit = await screen.findByRole("button", { name: /exit/i });
    await userEvent.click(exit);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(EXIT_PATH, { method: "POST" }),
    );
    await waitFor(() => expect(assignSpy).toHaveBeenCalledWith("/admin"));
  });

  it("still navigates to /admin when the exit response is malformed", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === STATUS_PATH) {
        return jsonResponse({ impersonating: true, target: TARGET });
      }
      if (url === EXIT_PATH && init?.method === "POST") {
        return { ok: false, json: async () => { throw new Error("bad json"); } } as unknown as Response;
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AdminImpersonationBanner />);
    const exit = await screen.findByRole("button", { name: /exit/i });
    await userEvent.click(exit);

    await waitFor(() => expect(assignSpy).toHaveBeenCalledWith("/admin"));
  });
});
