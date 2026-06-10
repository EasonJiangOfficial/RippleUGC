// @vitest-environment jsdom
/**
 * EarlyBirdSpotsLeft — the "Only N of 100 early-bird spots left" line shown
 * under the early-bird pill on the landing #pricing section, /pricing and
 * /pricing/decide.
 *
 * Covers:
 *   - happy path: renders the remaining count from /api/public/early-bird.
 *   - sold out: swaps to the "spots are gone" copy at remaining 0.
 *   - graceful absence: network failure, non-OK response, and malformed
 *     payloads all render NOTHING (the pill stands alone; no crash).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import { EarlyBirdSpotsLeft } from "@/components/pricing/EarlyBirdSpotsLeft";

function stubFetchJson(payload: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({
    ok,
    json: async () => payload,
  }) as unknown as Response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EarlyBirdSpotsLeft", () => {
  it("renders the remaining spot count from the public endpoint", async () => {
    const fetchMock = stubFetchJson({ total: 100, taken: 63, remaining: 37 });

    render(<EarlyBirdSpotsLeft />);

    await waitFor(() => {
      expect(
        screen.getByText(/of 100 early-bird spots left/i),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("37")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/public/early-bird");
  });

  it("swaps to the sold-out copy when remaining is 0", async () => {
    stubFetchJson({ total: 100, taken: 100, remaining: 0 });

    render(<EarlyBirdSpotsLeft />);

    await waitFor(() => {
      expect(
        screen.getByText(
          /early-bird spots are gone — current pricing still locked for existing users/i,
        ),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/spots left/i)).not.toBeInTheDocument();
  });

  it("renders nothing when the fetch rejects (network failure)", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<EarlyBirdSpotsLeft />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing on a non-OK response", async () => {
    const fetchMock = stubFetchJson({ error: "Unavailable" }, false);

    const { container } = render(<EarlyBirdSpotsLeft />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ["non-object", "nope"],
    ["missing fields", { total: 100 }],
    ["non-numeric remaining", { total: 100, taken: 1, remaining: "lots" }],
    ["negative remaining", { total: 100, taken: 120, remaining: -20 }],
    ["NaN remaining", { total: 100, taken: 0, remaining: Number.NaN }],
  ])("renders nothing on a malformed payload (%s)", async (_label, payload) => {
    const fetchMock = stubFetchJson(payload);

    const { container } = render(<EarlyBirdSpotsLeft />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
