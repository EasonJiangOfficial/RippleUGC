// @vitest-environment jsdom
/**
 * InspirationPickerPanel — tab labels + the per-tab explainer line.
 *
 * Verifies:
 *   - the catalogue tabs read All / Trending — "Creator accounts" is gone
 *     (owner ruling 2026-07-27);
 *   - the campaign-scoped set is "This campaign", "Niche", All, Trending, in
 *     that order (owner ask 2026-08-01);
 *   - a one-line hint under the tab row describes the ACTIVE tab and swaps
 *     when the tab does;
 *   - switching tabs still drives the listing request's `type` param.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/toast-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/toast-context")>();
  return {
    ...actual,
    useToast: () => ({
      toasts: [],
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      dismiss: vi.fn(),
    }),
    ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { InspirationPickerPanel } from "@/components/posts/InspirationPickerPanel";
import { ToastProvider } from "@/lib/toast-context";
import type { ReactNode } from "react";

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/inspiration/videos")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response;
    }
    if (url.includes("/inspiration")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ sources: [] }),
      } as Response;
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function listingTypes(): string[] {
  return fetchMock.mock.calls
    .map(([u]) => String(u))
    .filter((u) => u.includes("/api/inspiration/videos"))
    .map((u) => new URL(u, "https://x.test").searchParams.get("type") ?? "");
}

function renderPanel() {
  return render(
    withToast(
      <InspirationPickerPanel
        postId="post-1"
        open
        onClose={() => {}}
        onPicked={() => {}}
      />,
    ),
  );
}

describe("InspirationPickerPanel — tab labels", () => {
  it("labels the catalogue tabs All / Trending (no Creator accounts)", async () => {
    renderPanel();
    await waitFor(() => expect(listingTypes().length).toBeGreaterThan(0));

    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Trending" })).toBeInTheDocument();

    // Removed / renamed labels the owner called out.
    expect(
      screen.queryByRole("tab", { name: "Creator accounts" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Trend" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Creators" })).not.toBeInTheDocument();
  });

  it("orders the campaign-scoped set This campaign / Niche / All / Trending", async () => {
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId="camp-1"
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );

    const labels = (await screen.findAllByRole("tab")).map((t) => t.textContent);
    expect(labels).toEqual(["This campaign", "Niche", "All", "Trending"]);
  });

  it("keeps the wire values unchanged when a tab is selected", async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(listingTypes()).toContain("all"));

    await user.click(screen.getByRole("tab", { name: "Trending" }));
    await waitFor(() => expect(listingTypes()).toContain("trend"));

    // The removed tab must never appear on the wire from the UI.
    expect(listingTypes()).not.toContain("public_creator");
  });
});

describe("InspirationPickerPanel — active-tab explainer", () => {
  it("describes the active tab and swaps when the tab changes", async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(listingTypes().length).toBeGreaterThan(0));

    const hint = () => screen.getByTestId("picker-tab-hint").textContent ?? "";
    expect(hint()).toMatch(/inspiration library/i);

    await user.click(screen.getByRole("tab", { name: "Trending" }));
    await waitFor(() => expect(hint()).toMatch(/views per hour/i));
  });

  it("explains the campaign tab too when a campaignId is present", async () => {
    render(
      withToast(
        <InspirationPickerPanel
          postId="post-1"
          open
          campaignId="camp-1"
          onClose={() => {}}
          onPicked={() => {}}
        />,
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("picker-tab-hint").textContent ?? "").toMatch(
        /added to this campaign/i,
      ),
    );
  });
});
