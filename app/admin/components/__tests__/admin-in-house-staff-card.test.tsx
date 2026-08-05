// @vitest-environment jsdom
/**
 * AdminInHouseStaffCard — the org selector is GONE.
 *
 * In-house staff work for Ripple (the platform org is invisible plumbing), so the
 * card no longer asks the admin to pick an org: there is no Organization
 * dropdown, no "No org named Ripple" nag, submit no longer requires an org, and
 * the POST body carries NO brandId. The rendered copy mentions no org concept at
 * all (owner directive). Fetch is stubbed at the network boundary; the real
 * lib/admin/api-fetch parsing runs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

import { AdminInHouseStaffCard } from "@/app/admin/components/AdminInHouseStaffCard";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  // Default: the mount GET returns an empty platform-org roster.
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "POST") {
      return jsonResponse({
        ok: true,
        userId: "u1",
        email: "editor@x.com",
        role: "EDITOR",
        brandId: "platform-1",
      });
    }
    if (method === "DELETE") return jsonResponse({ ok: true });
    return jsonResponse({ staff: [], brandId: null }); // GET (loadStaff)
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminInHouseStaffCard — no org selector", () => {
  it("(22a) renders with NO org dropdown and NO 'No org named Ripple' nag", async () => {
    const { container } = render(<AdminInHouseStaffCard />);
    await screen.findByText(/No editor or VA seats yet/i); // mount GET settled

    // The old Organization <label>/<select> and the Ripple nag are gone.
    expect(screen.queryByText("Organization")).toBeNull();
    expect(screen.queryByText(/Select organization/i)).toBeNull();
    expect(screen.queryByText(/No org named/i)).toBeNull();
    // Only the Role select remains (no Organization select for a non-VA form).
    expect(container.querySelectorAll("select")).toHaveLength(1);
  });

  it("(22b) the rendered copy contains no 'org' / 'organization' string (platform org stays invisible)", async () => {
    const { container } = render(<AdminInHouseStaffCard />);
    await screen.findByText(/No editor or VA seats yet/i);
    const text = (container.textContent ?? "").toLowerCase();
    expect(text).not.toContain("organization");
    expect(text).not.toContain("org");
  });

  it("(22c) submit is ENABLED with no org selected, and the POST body has NO brandId", async () => {
    const { container } = render(<AdminInHouseStaffCard />);
    await screen.findByText(/No editor or VA seats yet/i);

    const emailInput = container.querySelector(
      'input[type="email"]',
    ) as HTMLInputElement;
    const passwordInputs = Array.from(
      container.querySelectorAll('input[type="password"]'),
    ) as HTMLInputElement[];
    expect(emailInput).toBeTruthy();
    expect(passwordInputs).toHaveLength(2);

    fireEvent.change(emailInput, { target: { value: "editor@x.com" } });
    fireEvent.change(passwordInputs[0], { target: { value: "SuperSecret123!" } });
    fireEvent.change(passwordInputs[1], { target: { value: "SuperSecret123!" } });

    const button = screen.getByRole("button", {
      name: /Create staff account/i,
    }) as HTMLButtonElement;
    // Enabled WITHOUT any org selection.
    expect(button.disabled).toBe(false);

    fireEvent.click(button);

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        (c) => (c[1] as RequestInit | undefined)?.method === "POST",
      );
      expect(postCall).toBeTruthy();
    });

    const postCall = fetchMock.mock.calls.find(
      (c) => (c[1] as RequestInit | undefined)?.method === "POST",
    )!;
    const body = JSON.parse((postCall[1] as RequestInit).body as string);
    // The core of the change: NO brandId is sent (server resolves the platform org).
    expect(body).not.toHaveProperty("brandId");
    expect(body.email).toBe("editor@x.com");
    expect(body.role).toBe("EDITOR");
  });

  it("(22d) submit stays DISABLED while the password is too short (negative)", async () => {
    const { container } = render(<AdminInHouseStaffCard />);
    await screen.findByText(/No editor or VA seats yet/i);

    const emailInput = container.querySelector(
      'input[type="email"]',
    ) as HTMLInputElement;
    const passwordInputs = Array.from(
      container.querySelectorAll('input[type="password"]'),
    ) as HTMLInputElement[];

    fireEvent.change(emailInput, { target: { value: "editor@x.com" } });
    fireEvent.change(passwordInputs[0], { target: { value: "short" } }); // < 12
    fireEvent.change(passwordInputs[1], { target: { value: "short" } });

    const button = screen.getByRole("button", {
      name: /Create staff account/i,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    // And no POST fired.
    expect(
      fetchMock.mock.calls.some(
        (c) => (c[1] as RequestInit | undefined)?.method === "POST",
      ),
    ).toBe(false);
  });
});
