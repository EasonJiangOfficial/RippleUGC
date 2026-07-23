// @vitest-environment jsdom
/**
 * Component tests for the brand "Required platforms" selector (owner request
 * 2026-07-22): a chips/checkbox picker for the four supported platforms,
 * wired to GET/PATCH /api/brand/campaign's `requiredPlatforms` field.
 *
 * Covers:
 *   - loads the campaign's current requiredPlatforms and pre-selects chips
 *   - Facebook renders as "Facebook Reels" (owner's own wording)
 *   - toggling a chip and saving PATCHes /api/brand/campaign
 *   - the explainer copy renders (mutation-check target — removing it fails
 *     this test)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { RequiredPlatformsCard } from "@/components/brand/RequiredPlatformsCard";
import { ToastProvider } from "@/lib/toast-context";

const fetchMock = vi.fn();

function renderCard() {
  return render(
    <ToastProvider>
      <RequiredPlatformsCard />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("RequiredPlatformsCard", () => {
  it("renders the four platform chips with Facebook labeled 'Facebook Reels'", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ requiredPlatforms: [] }),
    });
    renderCard();

    await waitFor(() =>
      expect(screen.getByTestId("required-platform-INSTAGRAM")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("required-platform-TIKTOK")).toBeInTheDocument();
    expect(screen.getByTestId("required-platform-YOUTUBE")).toBeInTheDocument();
    expect(screen.getByTestId("required-platform-FACEBOOK")).toHaveTextContent(
      "Facebook Reels",
    );
  });

  it("renders the one-line explainer copy", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ requiredPlatforms: [] }),
    });
    renderCard();

    await waitFor(() =>
      expect(screen.getByTestId("required-platform-INSTAGRAM")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/creators are nudged to connect and post to every required platform/i),
    ).toBeInTheDocument();
  });

  it("pre-selects chips from the loaded requiredPlatforms", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ requiredPlatforms: ["INSTAGRAM", "TIKTOK"] }),
    });
    renderCard();

    await waitFor(() =>
      expect(screen.getByTestId("required-platform-INSTAGRAM")).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(screen.getByTestId("required-platform-TIKTOK")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("required-platform-YOUTUBE")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("toggling a chip then saving PATCHes the new set", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requiredPlatforms: ["INSTAGRAM"] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requiredPlatforms: ["INSTAGRAM", "YOUTUBE"] }),
      });

    renderCard();
    await waitFor(() =>
      expect(screen.getByTestId("required-platform-INSTAGRAM")).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );

    fireEvent.click(screen.getByTestId("required-platform-YOUTUBE"));
    fireEvent.click(
      screen.getByRole("button", { name: /save required platforms/i }),
    );

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/campaign" && init?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      const body = JSON.parse((patch![1] as RequestInit).body as string);
      expect(body).toEqual({ requiredPlatforms: ["INSTAGRAM", "YOUTUBE"] });
    });
  });

  it("deselecting the only chip saves an empty requirement", async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requiredPlatforms: ["TIKTOK"] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requiredPlatforms: [] }),
      });

    renderCard();
    await waitFor(() =>
      expect(screen.getByTestId("required-platform-TIKTOK")).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );

    fireEvent.click(screen.getByTestId("required-platform-TIKTOK"));
    fireEvent.click(
      screen.getByRole("button", { name: /save required platforms/i }),
    );

    await waitFor(() => {
      const patch = fetchMock.mock.calls.find(
        ([url, init]) =>
          url === "/api/brand/campaign" && init?.method === "PATCH",
      );
      expect(patch).toBeTruthy();
      const body = JSON.parse((patch![1] as RequestInit).body as string);
      expect(body).toEqual({ requiredPlatforms: [] });
    });
  });
});
