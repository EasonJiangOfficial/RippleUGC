// @vitest-environment jsdom
/**
 * AdminStaffAssignmentsCard (Task #27) — the Manage-tab per-staff managed-creator
 * assignment surface. Fetch is stubbed at the network boundary (real
 * lib/admin/api-fetch parsing) so the tests exercise the true error-surfacing
 * pipeline: a server { error } 409/404 body must render as a READABLE inline
 * alert (B3), NEVER a raw-JSON blob or a browser alert(). Role routing (VA vs
 * editor → the correct endpoint) and the VA capacity guard are pinned too.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";

import { AdminStaffAssignmentsCard } from "@/app/admin/components/AdminStaffAssignmentsCard";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const STAFF = [
  { userId: "va-1", email: "va@x.com", name: "Vic VA", role: "VA", hasVaProfile: true },
  { userId: "ed-1", email: "ed@x.com", name: "Ed Editor", role: "EDITOR", hasVaProfile: false },
];
const CREATOR = { id: "c-1", name: "Cara Creator", email: "cara@x.com" };

/** Default GET wiring; `vaRow`/`postHandler` let a test tune capacity + writes. */
function installFetch(opts: {
  vaRow?: { userId: string; name: string; email: string; assignedCount: number; maxCreators: number };
  postHandler?: (url: string) => Response;
} = {}) {
  const vaRow =
    opts.vaRow ??
    { userId: "va-1", name: "Vic VA", email: "va@x.com", assignedCount: 0, maxCreators: 3 };
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET") {
      if (url === "/api/admin/ultra/staff") return jsonResponse({ staff: STAFF, brandId: "platform-1" });
      if (url === "/api/admin/ultra/va-assignments")
        return jsonResponse({ vas: [vaRow], creators: [CREATOR], assignments: [] });
      if (url === "/api/admin/ultra/editor-assignments")
        return jsonResponse({ editors: [], creators: [CREATOR], assignments: [] });
      throw new Error(`unexpected GET: ${url}`);
    }
    if (opts.postHandler) return opts.postHandler(url);
    return jsonResponse({ ok: true });
  });
}

/** [staffSelect, creatorSelect] in render order. */
function selects(): HTMLSelectElement[] {
  return screen.getAllByRole("combobox") as HTMLSelectElement[];
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminStaffAssignmentsCard", () => {
  it("lists both a VA and an editor staff member", async () => {
    installFetch();
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => {
      expect(screen.getByText(/Vic VA · VA/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Ed Editor · Editor/)).toBeInTheDocument();
  });

  it("assigning a VA POSTs to the VA endpoint with { vaUserId, creatorUserId }", async () => {
    installFetch();
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => expect(screen.getByText(/Vic VA · VA/)).toBeInTheDocument());

    const [staffSel, creatorSel] = selects();
    fireEvent.change(staffSel, { target: { value: "va-1" } });
    fireEvent.change(creatorSel, { target: { value: "c-1" } });
    fireEvent.click(screen.getByRole("button", { name: /assign to creator/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/ultra/va-assignments",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ vaUserId: "va-1", creatorUserId: "c-1" }),
        }),
      );
    });
  });

  it("assigning an EDITOR routes to the editor endpoint with { editorUserId, creatorUserId }", async () => {
    installFetch();
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => expect(screen.getByText(/Ed Editor · Editor/)).toBeInTheDocument());

    const [staffSel, creatorSel] = selects();
    fireEvent.change(staffSel, { target: { value: "ed-1" } });
    fireEvent.change(creatorSel, { target: { value: "c-1" } });
    fireEvent.click(screen.getByRole("button", { name: /assign to creator/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/ultra/editor-assignments",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ editorUserId: "ed-1", creatorUserId: "c-1" }),
        }),
      );
    });
    // Never the VA endpoint for an editor.
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/admin/ultra/va-assignments",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("(B3) surfaces a VA over-capacity 409 as a READABLE inline alert, not raw JSON", async () => {
    installFetch({
      postHandler: () =>
        jsonResponse({ error: "A VA can manage at most 3 creators" }, 409),
    });
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => expect(screen.getByText(/Vic VA · VA/)).toBeInTheDocument());

    const [staffSel, creatorSel] = selects();
    fireEvent.change(staffSel, { target: { value: "va-1" } });
    fireEvent.change(creatorSel, { target: { value: "c-1" } });
    fireEvent.click(screen.getByRole("button", { name: /assign to creator/i }));

    // Mutation smoke: breaking the error surfacing fails HERE.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A VA can manage at most 3 creators");
    // The exact server string only — no JSON braces / envelope leaked.
    expect(alert.textContent).not.toMatch(/[{}]/);
  });

  it("(B3) surfaces a cross-org editor 409 as a readable alert", async () => {
    installFetch({
      postHandler: () =>
        jsonResponse({ error: "That creator belongs to a different organization." }, 409),
    });
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => expect(screen.getByText(/Ed Editor · Editor/)).toBeInTheDocument());

    const [staffSel, creatorSel] = selects();
    fireEvent.change(staffSel, { target: { value: "ed-1" } });
    fireEvent.change(creatorSel, { target: { value: "c-1" } });
    fireEvent.click(screen.getByRole("button", { name: /assign to creator/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That creator belongs to a different organization.");
  });

  it("disables Assign and shows an at-capacity note when the VA is full", async () => {
    installFetch({
      vaRow: { userId: "va-1", name: "Vic VA", email: "va@x.com", assignedCount: 3, maxCreators: 3 },
    });
    render(<AdminStaffAssignmentsCard />);
    await waitFor(() => expect(screen.getByText(/Vic VA · VA/)).toBeInTheDocument());

    fireEvent.change(selects()[0], { target: { value: "va-1" } });
    fireEvent.change(selects()[1], { target: { value: "c-1" } });

    expect(screen.getByText(/at capacity/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /assign to creator/i })).toBeDisabled();
  });
});
