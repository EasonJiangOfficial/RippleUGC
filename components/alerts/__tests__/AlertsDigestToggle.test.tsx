// @vitest-environment jsdom
/**
 * Component tests for AlertsDigestToggle — the brand/community-WIDE bulk
 * "Daily Discord digest" control on the Alerts page's Discord section.
 *
 * Covers: loading -> ON/OFF/mixed rendering from GET counts, the PATCH
 * payload sent on toggle (org-kind-agnostic — same endpoint regardless of
 * variant, since the component itself takes no variant prop), and the
 * optimistic-revert-on-failure contract (mirrors CreatorDigestToggleCard's
 * pattern).
 *
 * framer-motion is mocked with a CACHED per-tag proxy (GlassCard uses
 * motion.div) — an uncached proxy remounts the subtree every render, a
 * known flake source in this suite (see AlertsPageClient.test.tsx).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const { toastMock } = vi.hoisted(() => ({
  toastMock: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/lib/toast-context", () => ({ useToast: () => toastMock }));

vi.mock("framer-motion", () => {
  const React = require("react");
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        React.forwardRef((props: Record<string, unknown>, ref: unknown) => {
          const { initial, animate, exit, transition, whileTap, ...rest } =
            props;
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

import { AlertsDigestToggle } from "@/components/alerts/AlertsDigestToggle";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function mockGet(enabledCount: number, totalCount: number) {
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: () => Promise.resolve({ enabledCount, totalCount }),
  });
}

describe("AlertsDigestToggle · state rendering", () => {
  it("renders ON when every creator has the digest enabled", async () => {
    mockGet(10, 10);
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF when no creator has the digest enabled", async () => {
    mockGet(0, 10);
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });

  it("renders OFF (never lying as fully-on) plus an 'X of Y' caption when mixed", async () => {
    mockGet(4, 10);
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(await screen.findByTestId("alerts-digest-mixed")).toHaveTextContent(
      "On for 4 of 10 creators",
    );
  });

  it("renders OFF with no mixed caption when the org has zero creators", async () => {
    mockGet(0, 0);
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    expect(screen.queryByTestId("alerts-digest-mixed")).toBeNull();
  });
});

describe("AlertsDigestToggle · toggling", () => {
  it("clicking while mixed bulk-sets ALL to true (moves toward fully-on first) and PATCHes the right payload", async () => {
    mockGet(4, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: true }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(toastMock.success).toHaveBeenCalledWith(
      "Daily digest on for all creators",
    );
  });

  it("clicking while fully-on bulk-sets ALL to false", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ ok: true }) });
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/brand/alerts/digest",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ discordDigestEnabled: false }),
        }),
      ),
    );
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
  });

  it("reverts optimistic state and toasts an error when the PATCH fails", async () => {
    mockGet(10, 10);
    fetchMock.mockResolvedValueOnce({ ok: false, json: () => Promise.resolve({}) });
    render(<AlertsDigestToggle />);
    const sw = await screen.findByTestId("alerts-digest-toggle");
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(sw);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(
      "Could not update the digest setting",
    ));
    // Reverted back to ON — the switch never lies about state.
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});
