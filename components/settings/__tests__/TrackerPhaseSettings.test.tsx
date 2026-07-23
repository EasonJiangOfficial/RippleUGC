// @vitest-environment jsdom
/**
 * Component tests for TrackerPhaseSettings — the "Tracker phases" settings card
 * shared by the brand and community facet groups. Covers the add flow (POST
 * /api/org/tracker-phases with a label, row appended), the delete flow (DELETE
 * /api/org/tracker-phases/[id], row removed — assignments clear server-side via
 * SetNull), inline rename (PATCH), and a surfaced API error (duplicate label →
 * toast). Mirrors MemberStatusSettings.test.tsx; phases have a label only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({ error: toastError, success: toastSuccess }),
}));

import { TrackerPhaseSettings } from "@/components/settings/TrackerPhaseSettings";

const ONBOARDING = { id: "p1", label: "Onboarding", sortOrder: 0 };

interface Call {
  url: string;
  method: string;
  body?: unknown;
}

function mockFetch({
  phases = [ONBOARDING],
  postResponse,
  orgKind = "brand",
}: {
  phases?: unknown[];
  postResponse?: { ok: boolean; status: number; body: unknown };
  orgKind?: "brand" | "community";
} = {}): Call[] {
  const calls: Call[] = [];
  const collectionUrl = `/api/org/tracker-phases?orgKind=${orgKind}`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url === collectionUrl && method === "GET") {
        return new Response(JSON.stringify({ phases }), { status: 200 });
      }
      if (url === collectionUrl && method === "POST") {
        if (postResponse) {
          return {
            ok: postResponse.ok,
            status: postResponse.status,
            json: async () => postResponse.body,
          };
        }
        const body = JSON.parse(String(init?.body));
        return {
          ok: true,
          status: 201,
          json: async () => ({
            phase: { id: "new-1", label: body.label, sortOrder: 1 },
          }),
        };
      }
      if (method === "DELETE") {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (method === "PATCH") {
        const body = JSON.parse(String(init?.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({ phase: { ...ONBOARDING, ...body } }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("TrackerPhaseSettings", () => {
  it("uses community-scoped URLs for list, create, update, and delete", async () => {
    const calls = mockFetch({ orgKind: "community" });
    render(<TrackerPhaseSettings orgKind="community" />);
    const labelInput = await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New phase name"), {
      target: { value: "Ramping" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );

    fireEvent.change(labelInput, { target: { value: "Kickoff" } });
    fireEvent.click(screen.getByRole("button", { name: /save onboarding/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /delete kickoff/i }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE")).toBe(true),
    );

    expect(calls.find((c) => c.method === "GET")?.url).toBe(
      "/api/org/tracker-phases?orgKind=community",
    );
    expect(calls.find((c) => c.method === "POST")?.url).toBe(
      "/api/org/tracker-phases?orgKind=community",
    );
    expect(calls.find((c) => c.method === "PATCH")?.url).toBe(
      "/api/org/tracker-phases/p1?orgKind=community",
    );
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe(
      "/api/org/tracker-phases/p1?orgKind=community",
    );
  });

  it("lists the org's existing phases", async () => {
    mockFetch();
    render(<TrackerPhaseSettings orgKind="brand" />);

    expect(await screen.findByDisplayValue("Onboarding")).toBeTruthy();
    expect(screen.getByText("Tracker phases")).toBeTruthy();
  });

  it("adds a phase: POSTs the label and appends the row", async () => {
    const calls = mockFetch();
    render(<TrackerPhaseSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New phase name"), {
      target: { value: "Ramping" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));

    await waitFor(() =>
      expect(screen.getByDisplayValue("Ramping")).toBeTruthy(),
    );
    const post = calls.find((c) => c.method === "POST");
    expect(post!.url).toBe("/api/org/tracker-phases?orgKind=brand");
    expect(post!.body).toEqual({ label: "Ramping" });
    expect(toastSuccess).toHaveBeenCalledWith("Phase added");
    expect(
      (screen.getByLabelText("New phase name") as HTMLInputElement).value,
    ).toBe("");
  });

  it("refuses to POST an empty label (inline toast, no request)", async () => {
    const calls = mockFetch();
    render(<TrackerPhaseSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.click(screen.getByRole("button", { name: /add/i }));
    expect(toastError).toHaveBeenCalledWith("Enter a phase name");
    expect(calls.find((c) => c.method === "POST")).toBeUndefined();
  });

  it("surfaces a duplicate-label 409 from the API as a toast", async () => {
    mockFetch({
      postResponse: {
        ok: false,
        status: 409,
        body: { error: "A phase with that name already exists" },
      },
    });
    render(<TrackerPhaseSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New phase name"), {
      target: { value: "onboarding" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "A phase with that name already exists",
      ),
    );
  });

  it("deletes a phase: DELETEs by id and removes the row", async () => {
    const calls = mockFetch();
    render(<TrackerPhaseSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.click(screen.getByRole("button", { name: /delete onboarding/i }));

    await waitFor(() =>
      expect(screen.queryByDisplayValue("Onboarding")).toBeNull(),
    );
    const del = calls.find((c) => c.method === "DELETE");
    expect(del!.url).toBe("/api/org/tracker-phases/p1?orgKind=brand");
    expect(toastSuccess).toHaveBeenCalledWith("Phase deleted");
    expect(screen.getByText(/no phases yet/i)).toBeTruthy();
  });

  it("renames a phase inline: Save PATCHes the trimmed label", async () => {
    const calls = mockFetch();
    render(<TrackerPhaseSettings orgKind="brand" />);
    const labelInput = await screen.findByDisplayValue("Onboarding");

    fireEvent.change(labelInput, { target: { value: " Kickoff " } });
    fireEvent.click(screen.getByRole("button", { name: /save onboarding/i }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")).toBeTruthy(),
    );
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/org/tracker-phases/p1?orgKind=brand");
    expect(patch.body).toEqual({ label: "Kickoff" });
  });
});
