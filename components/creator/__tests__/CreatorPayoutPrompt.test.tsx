// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CreatorPayoutPrompt } from "@/components/creator/CreatorPayoutPrompt";

function mockFetch(impl: (url: string) => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((u: string) => impl(u)) as unknown as typeof fetch);
}
const res = (ok: boolean, body: unknown, status = ok ? 200 : 404) =>
  ({ ok, status, json: async () => body }) as Response;

describe("CreatorPayoutPrompt — Connect flag + connection gating", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("renders NOTHING when the Connect flag is off (status endpoint 404s)", async () => {
    mockFetch(async () => res(false, {}));
    const { container } = render(<CreatorPayoutPrompt />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });

  it("shows a connect-bank CTA when payouts are not yet enabled", async () => {
    mockFetch(async () => res(true, { status: "NOT_STARTED", payoutsEnabled: false, detailsSubmitted: false }));
    render(<CreatorPayoutPrompt />);
    await waitFor(() => expect(screen.getByText(/Connect bank/i)).toBeTruthy());
  });

  it("renders NOTHING once payouts are enabled", async () => {
    mockFetch(async () => res(true, { status: "ACTIVE", payoutsEnabled: true, detailsSubmitted: true }));
    const { container } = render(<CreatorPayoutPrompt />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
