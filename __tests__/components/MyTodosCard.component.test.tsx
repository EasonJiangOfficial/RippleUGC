// @vitest-environment jsdom
/**
 * MyTodosCard — React Testing Library component test for the new inline EDIT
 * flow (the card already supported add / complete / delete; edit was the gap).
 *
 * The self-todo API (PATCH /api/community/self-todos/[id]) already accepts the
 * full field set, so these tests pin the UI wiring: the Pencil opens an edit
 * row, Save PATCHes the edited fields to the right URL, and the client guard
 * blocks a start-after-due range before any round-trip (matching the API + DB
 * CHECK).
 *
 * DateField is stubbed to a plain input so the test targets values, not the
 * DateTimePicker internals; fetch is mocked per URL + method.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/ui/DateField", () => ({
  todayLocalISODate: () => "2026-07-01",
  DateField: ({
    value,
    onChange,
    placeholder,
  }: {
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
  }) => (
    <input
      aria-label={placeholder}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

import { MyTodosCard } from "@/components/community/MyTodosCard";

const TODO = {
  id: "st1",
  title: "Post 3 reels",
  description: null as string | null,
  startDate: null as string | null,
  dueDate: "2026-07-10T00:00:00.000Z",
  completedAt: null as string | null,
  status: "upcoming" as const,
};

function jsonRes(body: unknown, ok = true) {
  return Promise.resolve({ ok, json: async () => body } as Response);
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn((url: string, opts?: RequestInit) => {
    const method = opts?.method ?? "GET";
    if (url === "/api/community/self-todos" && method === "GET") {
      return jsonRes({ todos: [TODO] });
    }
    if (url.startsWith("/api/community/self-todos/") && method === "PATCH") {
      return jsonRes({ ok: true });
    }
    return jsonRes({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** The body of the first PATCH call to the per-todo endpoint, parsed. */
function lastPatchBody() {
  const call = fetchMock.mock.calls.find(
    ([url, opts]) =>
      typeof url === "string" &&
      url.startsWith("/api/community/self-todos/") &&
      (opts as RequestInit | undefined)?.method === "PATCH",
  );
  return call ? JSON.parse((call[1] as RequestInit).body as string) : null;
}

describe("<MyTodosCard /> — inline edit", () => {
  it("opens an edit row from the Pencil and PATCHes the edited title to /[id]", async () => {
    const user = userEvent.setup();
    render(<MyTodosCard />);

    // The seeded to-do renders.
    expect(await screen.findByText("Post 3 reels")).toBeInTheDocument();

    // Enter edit mode.
    await user.click(screen.getByLabelText("Edit to-do"));
    const titleInput = screen.getByLabelText("To-do title") as HTMLInputElement;
    expect(titleInput.value).toBe("Post 3 reels");

    // Edit the title and save.
    fireEvent.change(titleInput, { target: { value: "Post 5 reels this week" } });
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(lastPatchBody()).toMatchObject({ title: "Post 5 reels this week" });
    });
    // PATCH targets the row id, and carries the full field set the API expects.
    const patchCall = fetchMock.mock.calls.find(
      ([, o]) => (o as RequestInit | undefined)?.method === "PATCH",
    );
    expect(patchCall?.[0]).toBe("/api/community/self-todos/st1");
    expect(lastPatchBody()).toMatchObject({
      title: "Post 5 reels this week",
      description: null,
      startDate: null,
      dueDate: "2026-07-10",
    });
  });

  it("blocks a start-after-due range client-side (Save disabled, no PATCH)", async () => {
    const user = userEvent.setup();
    render(<MyTodosCard />);
    await screen.findByText("Post 3 reels");
    await user.click(screen.getByLabelText("Edit to-do"));

    // Due is pre-filled to 2026-07-10; push start past it.
    fireEvent.change(screen.getByLabelText("Start date"), {
      target: { value: "2026-07-20" },
    });

    expect(
      screen.getByText(/Start date must be on or before the due date/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    // No PATCH was attempted.
    expect(
      fetchMock.mock.calls.some(([, o]) => (o as RequestInit | undefined)?.method === "PATCH"),
    ).toBe(false);
  });

  it("Cancel leaves edit mode without a PATCH", async () => {
    const user = userEvent.setup();
    render(<MyTodosCard />);
    await screen.findByText("Post 3 reels");
    await user.click(screen.getByLabelText("Edit to-do"));
    expect(screen.getByLabelText("To-do title")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    await waitFor(() =>
      expect(screen.queryByLabelText("To-do title")).not.toBeInTheDocument(),
    );
    expect(
      fetchMock.mock.calls.some(([, o]) => (o as RequestInit | undefined)?.method === "PATCH"),
    ).toBe(false);
  });
});
