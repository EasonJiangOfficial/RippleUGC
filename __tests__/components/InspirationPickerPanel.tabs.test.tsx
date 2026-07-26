// @vitest-environment jsdom
/**
 * InspirationPickerPanel — tab labels + the per-tab explainer line
 * (owner report 2026-07-26: "there's a tab called 'creators'. What does that
 * even mean? I don't even understand that one").
 *
 * Verifies:
 *   - the catalogue tabs read All / Trending / Creator accounts — "Trend" is
 *     gone, and so is the bare "Creators";
 *   - a one-line hint under the tab row describes the ACTIVE tab and swaps
 *     when the tab does;
 *   - the hint copy does NOT claim the creator library is per-user (it is a
 *     global table — PublicCreator has no user relation);
 *   - switching tabs still drives the listing request's `type` param, i.e. the
 *     relabel did not change the wire values.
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
  it("labels the catalogue tabs All / Trending / Creator accounts", async () => {
    renderPanel();
    await waitFor(() => expect(listingTypes().length).toBeGreaterThan(0));

    expect(screen.getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Trending" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "Creator accounts" }),
    ).toBeInTheDocument();

    // The two labels the owner called out are gone.
    expect(screen.queryByRole("tab", { name: "Trend" })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Creators" })).not.toBeInTheDocument();
  });

  it("keeps the wire values unchanged when a tab is selected", async () => {
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(listingTypes()).toContain("all"));

    await user.click(screen.getByRole("tab", { name: "Trending" }));
    await waitFor(() => expect(listingTypes()).toContain("trend"));

    await user.click(screen.getByRole("tab", { name: "Creator accounts" }));
    await waitFor(() => expect(listingTypes()).toContain("public_creator"));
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

    await user.click(screen.getByRole("tab", { name: "Creator accounts" }));
    await waitFor(() => expect(hint()).toMatch(/creator accounts/i));
  });

  it("does not claim the creator library is scoped to the current user", async () => {
    // PublicCreator is a GLOBAL table (@@unique([platform, username]), no user
    // relation), so "creators you track" / "your creators" would be a lie.
    const user = userEvent.setup();
    renderPanel();
    await waitFor(() => expect(listingTypes().length).toBeGreaterThan(0));

    await user.click(screen.getByRole("tab", { name: "Creator accounts" }));
    await waitFor(() =>
      expect(screen.getByTestId("picker-tab-hint").textContent ?? "").toMatch(
        /individual creator accounts/i,
      ),
    );
    expect(screen.getByTestId("picker-tab-hint").textContent ?? "").not.toMatch(
      /you track|your creators/i,
    );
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
