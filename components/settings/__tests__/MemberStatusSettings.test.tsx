// @vitest-environment jsdom
/**
 * Component tests for MemberStatusSettings — the "Member statuses" settings
 * card shared by the brand and community facet groups. Covers the add flow
 * (POST /api/org/member-statuses with label + color, row appended), the delete
 * flow (DELETE /api/org/member-statuses/[id], row removed — assignments clear
 * server-side via SetNull), and surfaced API errors (duplicate label → toast).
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

import { MemberStatusSettings } from "@/components/settings/MemberStatusSettings";

const ONBOARDING = { id: "s1", label: "Onboarding", color: "#112233", sortOrder: 0 };

interface Call {
  url: string;
  method: string;
  body?: unknown;
}

function mockFetch({
  statuses = [ONBOARDING],
  postResponse,
  orgKind = "brand",
}: {
  statuses?: unknown[];
  postResponse?: { ok: boolean; status: number; body: unknown };
  orgKind?: "brand" | "community";
} = {}): Call[] {
  const calls: Call[] = [];
  const collectionUrl = `/api/org/member-statuses?orgKind=${orgKind}`;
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
        // Real Response: the component reads the list through safeJson(),
        // which consumes res.text().
        return new Response(JSON.stringify({ statuses }), { status: 200 });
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
            status: { id: "new-1", label: body.label, color: body.color, sortOrder: 1 },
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
          json: async () => ({
            status: { ...ONBOARDING, ...body },
          }),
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

describe("MemberStatusSettings", () => {
  it("uses community-scoped URLs for list, create, update, and delete", async () => {
    const calls = mockFetch({ orgKind: "community" });
    render(<MemberStatusSettings orgKind="community" />);
    const labelInput = await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New status name"), {
      target: { value: "Paused" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );

    fireEvent.change(labelInput, { target: { value: "Ramp-up" } });
    fireEvent.click(screen.getByRole("button", { name: /save onboarding/i }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /delete ramp-up/i }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE")).toBe(true),
    );

    expect(calls.find((c) => c.method === "GET")?.url).toBe(
      "/api/org/member-statuses?orgKind=community",
    );
    expect(calls.find((c) => c.method === "POST")?.url).toBe(
      "/api/org/member-statuses?orgKind=community",
    );
    expect(calls.find((c) => c.method === "PATCH")?.url).toBe(
      "/api/org/member-statuses/s1?orgKind=community",
    );
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe(
      "/api/org/member-statuses/s1?orgKind=community",
    );
  });

  it("lists the org's existing statuses", async () => {
    mockFetch();
    render(<MemberStatusSettings orgKind="brand" />);

    expect(await screen.findByDisplayValue("Onboarding")).toBeTruthy();
    expect(screen.getByText("Member statuses")).toBeTruthy();
    expect(
      screen.getByText(/custom statuses your team can set/i),
    ).toBeTruthy();
  });

  it("adds a status: POSTs label + color and appends the row", async () => {
    const calls = mockFetch();
    render(<MemberStatusSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New status name"), {
      target: { value: "Paused" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));

    await waitFor(() =>
      expect(screen.getByDisplayValue("Paused")).toBeTruthy(),
    );
    const post = calls.find((c) => c.method === "POST");
    expect(post).toBeTruthy();
    expect(post!.url).toBe("/api/org/member-statuses?orgKind=brand");
    expect(post!.body).toEqual({ label: "Paused", color: "#3B82F6" });
    expect(toastSuccess).toHaveBeenCalledWith("Status added");
    // The add input clears for the next entry.
    expect(
      (screen.getByLabelText("New status name") as HTMLInputElement).value,
    ).toBe("");
  });

  it("refuses to POST an empty label (inline toast, no request)", async () => {
    const calls = mockFetch();
    render(<MemberStatusSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.click(screen.getByRole("button", { name: /add/i }));
    expect(toastError).toHaveBeenCalledWith("Enter a status name");
    expect(calls.find((c) => c.method === "POST")).toBeUndefined();
  });

  it("surfaces a duplicate-label 409 from the API as a toast", async () => {
    mockFetch({
      postResponse: {
        ok: false,
        status: 409,
        body: { error: "A status with that name already exists" },
      },
    });
    render(<MemberStatusSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.change(screen.getByLabelText("New status name"), {
      target: { value: "onboarding" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "A status with that name already exists",
      ),
    );
  });

  it("deletes a status: DELETEs by id and removes the row", async () => {
    const calls = mockFetch();
    render(<MemberStatusSettings orgKind="brand" />);
    await screen.findByDisplayValue("Onboarding");

    fireEvent.click(
      screen.getByRole("button", { name: /delete onboarding/i }),
    );

    await waitFor(() =>
      expect(screen.queryByDisplayValue("Onboarding")).toBeNull(),
    );
    const del = calls.find((c) => c.method === "DELETE");
    expect(del!.url).toBe("/api/org/member-statuses/s1?orgKind=brand");
    expect(toastSuccess).toHaveBeenCalledWith("Status deleted");
    // Empty state returns once the last status is gone.
    expect(screen.getByText(/no statuses yet/i)).toBeTruthy();
  });

  it("renames a status inline: Save PATCHes the trimmed label", async () => {
    const calls = mockFetch();
    render(<MemberStatusSettings orgKind="brand" />);
    const labelInput = await screen.findByDisplayValue("Onboarding");

    fireEvent.change(labelInput, { target: { value: " Ramp-up " } });
    fireEvent.click(screen.getByRole("button", { name: /save onboarding/i }));

    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")).toBeTruthy(),
    );
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/org/member-statuses/s1?orgKind=brand");
    expect(patch.body).toEqual({ label: "Ramp-up", color: "#112233" });
  });

  describe("hex color input", () => {
    it("typing a valid hex (no leading #) live-previews the swatch and saves it normalized", async () => {
      const calls = mockFetch();
      render(<MemberStatusSettings orgKind="brand" />);
      await screen.findByDisplayValue("Onboarding");

      const colorInput = screen.getByLabelText("Color for Onboarding");
      fireEvent.change(colorInput, { target: { value: "4f7df0" } });

      // Live preview: the non-interactive swatch reflects the entered hex
      // immediately, before blur/save normalizes the visible text.
      const swatch = screen.getByTestId("color-swatch-s1");
      expect(swatch.style.backgroundColor).toBe("rgb(79, 125, 240)");
      // No error state for a valid (if un-prefixed) entry.
      expect(screen.queryByText(/invalid hex/i)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: /save onboarding/i }));
      await waitFor(() =>
        expect(calls.some((c) => c.method === "PATCH")).toBe(true),
      );
      const patch = calls.find((c) => c.method === "PATCH")!;
      expect(patch.body).toEqual({ label: "Onboarding", color: "#4f7df0" });
    });

    it("normalizes a missing leading # on blur", async () => {
      mockFetch();
      render(<MemberStatusSettings orgKind="brand" />);
      await screen.findByDisplayValue("Onboarding");

      const colorInput = screen.getByLabelText(
        "New status color",
      ) as HTMLInputElement;
      fireEvent.change(colorInput, { target: { value: "10B981" } });
      expect(colorInput.value).toBe("10B981");

      fireEvent.blur(colorInput);
      expect(colorInput.value).toBe("#10B981");
    });

    it("invalid hex shows an error state and does not save (existing row)", async () => {
      const calls = mockFetch();
      render(<MemberStatusSettings orgKind="brand" />);
      await screen.findByDisplayValue("Onboarding");

      const colorInput = screen.getByLabelText("Color for Onboarding");
      fireEvent.change(colorInput, { target: { value: "not-a-color" } });

      expect(screen.getByText(/invalid hex/i)).toBeTruthy();
      const saveButton = screen.getByRole("button", {
        name: /save onboarding/i,
      });
      expect(saveButton).toBeDisabled();

      fireEvent.click(saveButton);
      await new Promise((r) => setTimeout(r, 0));
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    });

    it("invalid hex on the new-status row blocks Add with a toast, no POST", async () => {
      const calls = mockFetch();
      render(<MemberStatusSettings orgKind="brand" />);
      await screen.findByDisplayValue("Onboarding");

      fireEvent.change(screen.getByLabelText("New status name"), {
        target: { value: "Paused" },
      });
      fireEvent.change(screen.getByLabelText("New status color"), {
        target: { value: "#zzzzzz" },
      });
      fireEvent.click(screen.getByRole("button", { name: /add/i }));

      expect(toastError).toHaveBeenCalledWith(
        "Enter a valid hex color like #4F7DF0",
      );
      expect(calls.find((c) => c.method === "POST")).toBeUndefined();
    });
  });
});
