// @vitest-environment jsdom
/**
 * StudentViewLauncher — the leader dashboard's "Student view" button.
 *
 * It is the ONLY entry point to a read-only member-surface preview since
 * CreatorProgramNav's "Owner ·" group was removed as a duplicate of the
 * community workspace nav, so its two properties matter: it appears only for a
 * community the viewer OWNS, and it POSTs the start route for THAT community
 * and follows the redirect the server hands back.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { StudentViewLauncher } from "@/components/community/StudentViewLauncher";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function stubPrograms(programs: unknown[]) {
  fetchMock.mockImplementation((url: RequestInfo | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/api/creator/programs")) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ programs }) });
    }
    if (u.endsWith("/student-view") && init?.method === "POST") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ ok: true, redirect: "/community-view/owned-9" }),
      });
    }
    return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
  });
}

describe("StudentViewLauncher", () => {
  it("renders nothing when the viewer owns no community", async () => {
    stubPrograms([
      { id: "joined", name: "Joined Co", orgType: "COMMUNITY", relation: "MEMBER" },
    ]);
    const { container } = render(<StudentViewLauncher />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing when the programs fetch fails (the dashboard is not blocked on it)", async () => {
    fetchMock.mockRejectedValue(new Error("network"));
    const { container } = render(<StudentViewLauncher />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("POSTs the start route for the OWNED community and follows the returned redirect", async () => {
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { assign }, writable: true });
    stubPrograms([
      { id: "joined", name: "Joined Co", orgType: "COMMUNITY", relation: "MEMBER" },
      { id: "owned-9", name: "My Community", orgType: "COMMUNITY", relation: "OWNER" },
    ]);

    render(<StudentViewLauncher />);
    const btn = await screen.findByRole("button", { name: /student view/i });
    btn.click();

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/community/owned-9/student-view", {
        method: "POST",
      }),
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/community-view/owned-9"));
  });

  it("finds the owned community through the `relations` array too", async () => {
    stubPrograms([
      {
        id: "both",
        name: "Dual Hat",
        orgType: "COMMUNITY",
        relation: "MEMBER",
        relations: ["MEMBER", "OWNER"],
      },
    ]);
    render(<StudentViewLauncher />);
    expect(await screen.findByRole("button", { name: /student view/i })).toBeTruthy();
  });

  it("ignores a BRAND org (there is no member surface to preview)", async () => {
    stubPrograms([{ id: "b", name: "Axle", orgType: "BRAND", relation: "OWNER" }]);
    const { container } = render(<StudentViewLauncher />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
