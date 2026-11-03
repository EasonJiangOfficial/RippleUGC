// @vitest-environment jsdom
/**
 * Component tests for MyProgressLogCard — the member SELF-REPORT composer
 * mounted in CreatorWorkspaceHub. Covers the char counter/boundary disable,
 * today's-entry-becomes-editable-inline (no duplicate post), and the
 * multi-community org picker only appearing when the member belongs to >1.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import { MyProgressLogCard } from "@/components/community/MyProgressLogCard";
import { pickOption, selectedText } from "@/__tests__/helpers/select-field";

function entry(over: Record<string, unknown> = {}) {
  return {
    id: "e1",
    orgId: "community-A",
    orgName: "Alpha Community",
    authorRole: "MEMBER",
    authorName: null,
    entryDate: "2026-07-22T00:00:00.000Z",
    body: "Posted a reel today",
    createdAt: "2026-07-22T09:00:00.000Z",
    updatedAt: "2026-07-22T09:00:00.000Z",
    editable: true,
    ...over,
  };
}

function mockFetch({
  entries = [] as unknown[],
  communities = [{ orgId: "community-A", orgName: "Alpha Community" }] as unknown[],
} = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.includes("/api/community/member/progress-log") && method === "GET") {
        return { ok: true, status: 200, json: async () => ({ entries, communities }) };
      }
      if (method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return {
          ok: true,
          status: 201,
          json: async () => ({
            entry: entry({ id: "new-1", body: body.body, orgId: body.orgId ?? "community-A" }),
          }),
        };
      }
      if (method === "PATCH") {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "nope" }) };
    }),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("MyProgressLogCard · composer", () => {
  it("renders a blank composer with a live char counter", async () => {
    mockFetch();
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByPlaceholderText(/today's update/i), {
      target: { value: "Hello" },
    });
    expect(screen.getByText("5/2000")).toBeInTheDocument();
  });

  it("disables Post at the character boundary (empty input)", async () => {
    mockFetch();
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /^post$/i })).toBeDisabled();
  });

  it("posts today's update", async () => {
    mockFetch();
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByPlaceholderText(/today's update/i), {
      target: { value: "Shipped 2 videos" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^post$/i }));
    await waitFor(() =>
      expect(screen.getByDisplayValue("Shipped 2 videos")).toBeInTheDocument(),
    );
  });
});

describe("MyProgressLogCard · today's entry", () => {
  it("pre-fills today's existing entry as editable instead of a blank composer", async () => {
    mockFetch({ entries: [entry({ id: "today-1", body: "Already posted today" })] });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByDisplayValue("Already posted today")).toBeInTheDocument(),
    );
    // No second blank "Today's update…" box — the existing entry IS the composer.
    expect(screen.queryByPlaceholderText(/today's update/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /update/i })).toBeInTheDocument();
  });

  it("does not treat a past (non-editable) entry as today's entry", async () => {
    mockFetch({
      entries: [
        entry({ id: "past-1", body: "Yesterday's note", editable: false }),
      ],
    });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
  });
});

describe("MyProgressLogCard · multi-community picker", () => {
  it("shows NO org picker when the member belongs to exactly one community", async () => {
    mockFetch({ communities: [{ orgId: "community-A", orgName: "Alpha" }] });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    expect(screen.queryByLabelText(/community/i)).not.toBeInTheDocument();
  });

  it("shows an org picker when the member belongs to >1 community", async () => {
    mockFetch({
      communities: [
        { orgId: "community-A", orgName: "Alpha" },
        { orgId: "community-B", orgName: "Beta" },
      ],
    });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    expect(screen.getByLabelText(/community/i)).toBeInTheDocument();
  });

  it("an untouched picker posts to the community it shows (the first), never orgId \"\"", async () => {
    mockFetch({
      communities: [
        { orgId: "community-A", orgName: "Alpha" },
        { orgId: "community-B", orgName: "Beta" },
      ],
    });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    expect(selectedText(screen.getByLabelText(/community/i))).toBe("Alpha");
    fireEvent.change(screen.getByPlaceholderText(/today's update/i), {
      target: { value: "Shipped 2 videos" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^post$/i }));
    const fetchMock = vi.mocked(fetch);
    const isPost = ([, i]: unknown[]) => (i as RequestInit | undefined)?.method === "POST";
    await waitFor(() => expect(fetchMock.mock.calls.some(isPost)).toBe(true));
    const [, init] = fetchMock.mock.calls.find(isPost)!;
    expect(JSON.parse(String((init as RequestInit).body)).orgId).toBe("community-A");
  });

  it("posts to the community picked in the dropdown", async () => {
    mockFetch({
      communities: [
        { orgId: "community-A", orgName: "Alpha" },
        { orgId: "community-B", orgName: "Beta" },
      ],
    });
    render(<MyProgressLogCard />);
    await waitFor(() =>
      expect(screen.getByPlaceholderText(/today's update/i)).toBeInTheDocument(),
    );
    const picker = screen.getByLabelText(/community/i);
    expect(selectedText(picker)).toBe("Alpha");
    await pickOption(picker, "Beta");
    expect(selectedText(screen.getByLabelText(/community/i))).toBe("Beta");
    fireEvent.change(screen.getByPlaceholderText(/today's update/i), {
      target: { value: "Shipped 2 videos" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^post$/i }));
    const fetchMock = vi.mocked(fetch);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toBe(true),
    );
    const [, init] = fetchMock.mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === "POST",
    )!;
    expect(JSON.parse(String((init as RequestInit).body)).orgId).toBe("community-B");
  });
});
