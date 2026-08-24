// @vitest-environment jsdom
/**
 * Component tests for CreatorInfoCard — pinning that the "Daily Discord
 * digest" checkbox (+ its "send test digest now" affordance) is GONE (owner
 * decision 2026-07-16, relocated to the Alerts page's per-creator list) while
 * every other field (phone, weekly meeting, portfolio) still round-trips
 * through `${apiPrefix}/[id]/info` exactly as before.
 *
 * PARITY: this card is now mounted by BOTH leader creator-detail pages
 * (community + brand) via CreatorMemberOpsCard, each passing its own
 * `apiPrefix`. Every case below therefore runs against BOTH prefixes and
 * asserts the resolved URL, so a hardcoded `/api/community/...` sneaking back
 * in (which would make the BRAND card read another org's route family and 403)
 * fails here rather than in production.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } = props;
          return React.createElement(tag, { ...rest, ref });
        }),
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy({}, { get: (_t, tag: string) => passthrough(tag) }),
  };
});

/**
 * The weekly-meeting time is no longer a native `<input type="time">` — it is
 * TimeField, i.e. the shared DateTimePicker, which calls `useToast()` and so
 * throws when rendered outside a provider. Mocked rather than wrapped in a real
 * ToastProvider so these tests keep asserting on the card alone, and so a toast
 * fired by a future edit shows up as a call on this spy instead of as a live
 * portal the queries have to step around.
 */
vi.mock("@/lib/toast-context", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { CreatorInfoCard } from "@/components/community/CreatorInfoCard";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function mockGet(over: Partial<{
  phone: string | null;
  meetingDayOfWeek: number | null;
  meetingTime: string | null;
  portfolioUrl: string | null;
}> = {}) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () =>
      Promise.resolve({
        info: {
          phone: over.phone ?? null,
          meetingDayOfWeek: over.meetingDayOfWeek ?? null,
          meetingTime: over.meetingTime ?? null,
          portfolioUrl: over.portfolioUrl ?? null,
          // Server may still send this (route unchanged) — the client must
          // simply never render it.
          discordDigestEnabled: true,
        },
        email: "member@example.com",
        suggestedPortfolioUrl: null,
        discord: { connected: true, channelMapped: true },
      }),
  });
}

const PREFIXES = [
  "/api/community/creators",
  "/api/brand/creators",
] as const;

describe.each(PREFIXES)("CreatorInfoCard [%s] · digest control removed", (apiPrefix) => {
  it("never renders the 'Daily Discord digest' checkbox or label", async () => {
    mockGet();
    render(<CreatorInfoCard memberId="m1" apiPrefix={apiPrefix} />);
    expect(await screen.findByText("member@example.com")).toBeInTheDocument();

    expect(screen.queryByText("Daily Discord digest")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("never renders the 'Send test digest now' affordance", async () => {
    mockGet();
    render(<CreatorInfoCard memberId="m1" apiPrefix={apiPrefix} />);
    await screen.findByText("member@example.com");

    expect(
      screen.queryByRole("button", { name: /send test digest now/i }),
    ).not.toBeInTheDocument();
  });

  it("reads this org's OWN info route on mount (never the other side's)", async () => {
    mockGet();
    render(<CreatorInfoCard memberId="m1" apiPrefix={apiPrefix} />);
    await screen.findByText("member@example.com");
    expect(fetchMock).toHaveBeenCalledWith(`${apiPrefix}/m1/info`);
  });

  it("save PATCH payload omits discordDigestEnabled entirely", async () => {
    mockGet({ phone: "555-1234" });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<CreatorInfoCard memberId="m1" apiPrefix={apiPrefix} />);
    await screen.findByText("member@example.com");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        `${apiPrefix}/m1/info`,
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    const [, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
    const body = JSON.parse(String(init.body));
    expect(body).not.toHaveProperty("discordDigestEnabled");
    expect(body).toEqual({
      phone: "555-1234",
      meetingDayOfWeek: null,
      meetingTime: "",
      portfolioUrl: "",
    });
  });
});

describe.each(PREFIXES)("CreatorInfoCard [%s] · other fields still work", (apiPrefix) => {
  it("loads and edits phone/meeting/portfolio, saving the new values", async () => {
    mockGet({
      phone: "555-0000",
      meetingDayOfWeek: 2,
      meetingTime: "09:00",
      portfolioUrl: "https://example.com/portfolio",
    });
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<CreatorInfoCard memberId="m1" apiPrefix={apiPrefix} />);

    const phoneInput = await screen.findByLabelText("Phone");
    expect(phoneInput).toHaveValue("555-0000");
    fireEvent.change(phoneInput, { target: { value: "555-9999" } });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        `${apiPrefix}/m1/info`,
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            phone: "555-9999",
            meetingDayOfWeek: 2,
            meetingTime: "09:00",
            portfolioUrl: "https://example.com/portfolio",
          }),
        }),
      ),
    );
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });
});
